import React, { useState, useEffect, useRef, useMemo, Fragment } from 'react';

const DANCER_COLORS = ['#ff5470', '#4dabf7', '#51cf66', '#ffd43b', '#cc5de8', '#ff922b', '#22d3ee', '#f472b6'];
const LIGHT_COLORS = ['#fff3bf', '#a5d8ff', '#ffa8a8', '#b2f2bb', '#eebefa', '#ffd8a8'];
const FLASH_COLORS = ['#ffffff', '#fff3bf', '#a5d8ff'];
const LASER_COLORS = ['#ff5470', '#51cf66', '#4dabf7', '#cc5de8'];

function getGroundZ(elements, x, y) {
  let z = 0;
  for (const e of elements) {
    if (x < e.x || x > e.x + e.w) continue;
    if (y < e.y || y > e.y + e.d) continue;
    let elemZ = e.z;
    if (e.type === 'ramp' || e.type === 'stairs') {
      let t = 0;
      if (e.dir === 'N') t = 1 - (y - e.y) / e.d;
      else if (e.dir === 'S') t = (y - e.y) / e.d;
      else if (e.dir === 'E') t = (x - e.x) / e.w;
      else t = 1 - (x - e.x) / e.w;
      t = Math.max(0, Math.min(1, t));
      if (e.type === 'stairs') {
        // Altura escalonada: el personaje "sube" de a un peldaño, no de forma continua como la rampa
        const steps = Math.max(2, e.steps || 6);
        t = Math.ceil(t * steps) / steps;
      }
      elemZ = e.z * t;
    }
    if (elemZ > z) z = elemZ;
  }
  return z;
}

// Detecta el ancho real de pantalla (no un "modo" elegido a mano) y lo mantiene actualizado
// si el usuario rota el celular o cambia el tamaño de la ventana.
function useViewport() {
  const [width, setWidth] = useState(typeof window !== 'undefined' ? window.innerWidth : 1200);
  const [height, setHeight] = useState(typeof window !== 'undefined' ? window.innerHeight : 800);
  useEffect(() => {
    const onResize = () => { setWidth(window.innerWidth); setHeight(window.innerHeight); };
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
    };
  }, []);
  return {
    width, height,
    isMobile: width < 720,
    isTablet: width >= 720 && width < 1080,
    isDesktop: width >= 1080,
  };
}


// En pantallas táctiles el navegador dispara un mousedown "fantasma" tras cada toque, y la app
// escuchaba ambos (marcaba dos veces y dejaba un paso de "deshacer" vacío). Se descartan los
// eventos de mouse que llegan justo después de un toque.
if (typeof window !== 'undefined' && !window.__coreusTouchGuard) {
  window.__coreusTouchGuard = true;
  let lastTouch = 0;
  const stamp = () => { lastTouch = Date.now(); };
  window.addEventListener('touchstart', stamp, true);
  window.addEventListener('touchend', stamp, true);
  ['mousedown', 'mouseup', 'mousemove'].forEach((t) =>
    window.addEventListener(t, (e) => { if (Date.now() - lastTouch < 800) { e.stopPropagation(); } }, true));
}

// Doble toque/clic confiable en tablet (iOS no siempre dispara dblclick)
let __lastTap = 0;
const onDoubleTap = (fn) => (e) => {
  const now = Date.now();
  if (now - __lastTap < 350) { __lastTap = 0; fn(e); } else { __lastTap = now; }
};

function fmt(s) {
  const m = Math.floor(s / 60);
  const ss = Math.floor(s % 60);
  const cs = Math.floor((s % 1) * 100);
  return `${m}:${ss.toString().padStart(2, '0')}.${cs.toString().padStart(2, '0')}`;
}

// Simplifica un trazo grabado (Ramer–Douglas–Peucker): quita puntos redundantes casi
// colineales, conservando siempre el primero, el último y los cambios de dirección reales.
function simplifyPath(points, epsilon) {
  if (points.length < 3) return points;
  const perpDist = (pt, a, b) => {
    const dx = b.x - a.x, dy = b.y - a.y;
    const mag = Math.hypot(dx, dy);
    if (mag === 0) return Math.hypot(pt.x - a.x, pt.y - a.y);
    const u = ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / (mag * mag);
    const cx = a.x + u * dx, cy = a.y + u * dy;
    return Math.hypot(pt.x - cx, pt.y - cy);
  };
  const rdp = (pts, eps) => {
    if (pts.length < 3) return pts;
    let maxDist = 0, index = 0;
    const first = pts[0], last = pts[pts.length - 1];
    for (let i = 1; i < pts.length - 1; i++) {
      const d = perpDist(pts[i], first, last);
      if (d > maxDist) { maxDist = d; index = i; }
    }
    if (maxDist > eps) {
      const left = rdp(pts.slice(0, index + 1), eps);
      const right = rdp(pts.slice(index), eps);
      return left.slice(0, -1).concat(right);
    }
    return [first, last];
  };
  return rdp(points, epsilon);
}

// Recorre en línea recta el trayecto entre dos puntos y detecta si la altura "salta" de golpe
// en algún tramo — señal de que el personaje tendría que teletransportarse arriba de una
// plataforma en vez de subir por una rampa/escalera. Las rampas/escaleras reparten el cambio
// de altura en muchas muestras chicas; un salto grande en UNA sola muestra es sospechoso.
function findHeightJump(stageElements, x1, y1, x2, y2, samples = 14, curveX, curveY) {
  const hasCurve = typeof curveX === 'number' && typeof curveY === 'number';
  let prevZ = getGroundZ(stageElements, x1, y1);
  let maxJump = 0;
  for (let i = 1; i <= samples; i++) {
    const t = i / samples;
    let x, y;
    if (hasCurve) {
      const p = bezierPoint(x1, y1, curveX, curveY, x2, y2, t);
      x = p.x; y = p.y;
    } else {
      x = x1 + (x2 - x1) * t;
      y = y1 + (y2 - y1) * t;
    }
    const z = getGroundZ(stageElements, x, y);
    const jump = Math.abs(z - prevZ);
    if (jump > maxJump) maxJump = jump;
    prevZ = z;
  }
  return maxJump > 0.35 ? maxJump : 0;
}

// Envolvente convexa (monotone chain) sobre puntos ya proyectados {sx,sy} — se usa para dibujar
// el CONO real de un foco (ápice + círculo de la base) como un volumen sólido en la vista libre,
// en vez de aproximarlo con una línea y una esfera.
// Refleja un punto respecto al eje central del escenario — 'vertical' espeja izquierda/derecha
// (lo más común: formaciones simétricas stage-left/stage-right), 'horizontal' espeja fondo/frente.
function mirrorPoint(x, y, axis, gridCols, gridRows) {
  if (axis === 'horizontal') return { x, y: gridRows - y };
  return { x: gridCols - x, y };
}

// Punto sobre una curva Bézier cuadrática (p0 -> control -> p1) en el parámetro t [0,1].
// Con esto un tramo deja de ser sólo una línea recta: el bailarín puede arquear el camino.
function bezierPoint(p0x, p0y, cx, cy, p1x, p1y, t) {
  const mt = 1 - t;
  return {
    x: mt * mt * p0x + 2 * mt * t * cx + t * t * p1x,
    y: mt * mt * p0y + 2 * mt * t * cy + t * t * p1y,
  };
}
// Punto medio "natural" para arrancar una curva: desplazado perpendicular al segmento recto,
// así al activar "curvo" se ve un arco de entrada, no una línea degenerada.
function defaultCurveControl(x1, y1, x2, y2) {
  const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
  const dx = x2 - x1, dy = y2 - y1;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len, ny = dx / len; // normal unitario
  const offset = Math.max(0.6, len * 0.35);
  return { x: mx + nx * offset, y: my + ny * offset };
}

// Puntos muestreados a lo largo de un tramo — recto o curvo (Bézier) según tenga curveX/curveY
// el keyframe de llegada. Se reutiliza para calcular longitud de arco y para chequear alturas.
function sampleSegmentPoints(a, b, samples = 16) {
  const hasCurve = typeof b.curveX === 'number' && typeof b.curveY === 'number';
  const pts = [];
  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    if (hasCurve) {
      pts.push(bezierPoint(a.x, a.y, b.curveX, b.curveY, b.x, b.y, t));
    } else {
      pts.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    }
  }
  return pts;
}
function arcLength(a, b) {
  const pts = sampleSegmentPoints(a, b, 20);
  let len = 0;
  for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  return len;
}

// ================ DISEÑO 2026: cálculos puros (formaciones, cruces, balance, presets) ================

// Interpolación de una lista de marcas YA ORDENADAS (misma lógica que interp(): suave + curva).
// Progreso de un tramo a→b en el tiempo dado. "win" (en la marca de llegada) acota el movimiento a una
// ventana [inicio, fin] (fracciones del tramo): así un bailarín espera y sale más tarde (canon, ola, "llega en N counts").
function segProgress(a, b, time) {
  const span = b.time - a.time || 1;
  let t = (time - a.time) / span;
  if (Array.isArray(b.win)) {
    const [s, e] = b.win;
    t = e > s ? (t - s) / (e - s) : (t >= e ? 1 : 0);
  }
  t = Math.max(0, Math.min(1, t));
  if (b.ease === 'smooth') t = t * t * (3 - 2 * t);
  return t;
}

function interpSorted(kfs, time) {
  if (!kfs || kfs.length === 0) return null;
  if (time <= kfs[0].time) return { x: kfs[0].x, y: kfs[0].y };
  const last = kfs[kfs.length - 1];
  if (time >= last.time) return { x: last.x, y: last.y };
  for (let i = 0; i < kfs.length - 1; i++) {
    const a = kfs[i], b = kfs[i + 1];
    if (time >= a.time && time <= b.time) {
      const t = segProgress(a, b, time);
      if (typeof b.curveX === 'number' && typeof b.curveY === 'number') return bezierPoint(a.x, a.y, b.curveX, b.curveY, b.x, b.y, t);
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    }
  }
  return { x: kfs[0].x, y: kfs[0].y };
}

function dancerTracks(dancers, keyframes) {
  const map = {};
  dancers.forEach((d) => { map[d.id] = []; });
  keyframes.forEach((k) => { if (k.entityType === 'dancer' && map[k.entityId]) map[k.entityId].push(k); });
  Object.values(map).forEach((arr) => arr.sort((a, b) => a.time - b.time));
  return map;
}

// Hacia dónde mira un bailarín en el tiempo t: la última marca con "facing" definida (grados, 0 = al público).
function facingAt(kfs, time) {
  let f = null;
  for (const k of kfs || []) { if (k.time <= time + 0.02 && typeof k.facing === 'number') f = k.facing; if (k.time > time + 0.02) break; }
  return f;
}

// Cruces: dos bailarines a menos de minDist mientras al menos uno se está moviendo.
// Devuelve un aviso por cada episodio (no uno por cada muestra).
function detectCrossings(dancers, keyframes, duration, minDist = 0.6, step = 0.1, tStart = 0) {
  const tracks = dancerTracks(dancers, keyframes);
  const ids = dancers.map((d) => d.id).filter((id) => tracks[id].length > 0);
  const out = [];
  const inEpisode = {};
  const prev = {};
  for (let t = tStart; t <= duration + 1e-6; t += step) {
    const pos = {};
    ids.forEach((id) => { pos[id] = interpSorted(tracks[id], t); });
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
      const a = ids[i], b = ids[j], key = `${a}|${b}`;
      const pa = pos[a], pb = pos[b];
      const d = Math.hypot(pa.x - pb.x, pa.y - pb.y);
      const movingA = prev[a] && Math.hypot(pa.x - prev[a].x, pa.y - prev[a].y) > 1e-4;
      const movingB = prev[b] && Math.hypot(pb.x - prev[b].x, pb.y - prev[b].y) > 1e-4;
      if (d < minDist && (movingA || movingB)) {
        if (!inEpisode[key]) { inEpisode[key] = { a, b, time: t, minDist: d, x: (pa.x + pb.x) / 2, y: (pa.y + pb.y) / 2 }; out.push(inEpisode[key]); }
        else if (d < inEpisode[key].minDist) { Object.assign(inEpisode[key], { minDist: d, time: t, x: (pa.x + pb.x) / 2, y: (pa.y + pb.y) / 2 }); }
      } else if (d >= minDist + 0.15) {
        inEpisode[key] = null;
      }
    }
    ids.forEach((id) => { prev[id] = pos[id]; });
  }
  return out.sort((x, y) => x.time - y.time);
}

// Formaciones: los momentos donde hay marcas de bailarines (agrupados si están a menos de tol segundos).
function deriveFormations(dancers, keyframes, bpm = 120, tol = 0.3) {
  const tracks = dancerTracks(dancers, keyframes);
  // las marcas de paso ("via": puntos intermedios de un trazo o una grabación) no son formaciones
  const times = keyframes.filter((k) => k.entityType === 'dancer' && tracks[k.entityId] && !k.via).map((k) => k.time).sort((a, b) => a - b);
  const groups = [];
  times.forEach((t) => { const g = groups[groups.length - 1]; if (g && t - g[g.length - 1] <= tol) g.push(t); else groups.push([t]); });
  // Es formación si al menos la mitad del elenco tiene marca en ese momento (una marca suelta de un solo
  // bailarín, o lo que quedó de una grabación vieja, no llena la barra de cuadros)
  const need = Math.max(1, Math.ceil(dancers.filter((d) => tracks[d.id] && tracks[d.id].length).length / 2));
  const kept = groups.filter((g) => {
    const ids = new Set(keyframes.filter((k) => k.entityType === 'dancer' && tracks[k.entityId] && !k.via && k.time >= g[0] - 1e-6 && k.time <= g[g.length - 1] + 1e-6).map((k) => k.entityId));
    return ids.size >= need;
  });
  const beat = 60 / (bpm || 120);
  return kept.map((g, i) => {
    const time = g[0];
    const beatIdx = Math.round(time / beat);
    return {
      index: i + 1, time,
      count: (beatIdx % 8) + 1, phrase: Math.floor(beatIdx / 8) + 1, beatIdx,
      positions: dancers.map((d) => { const p = interpSorted(tracks[d.id], time + 0.001); return p ? { id: d.id, color: d.color, name: d.name, role: d.role, x: p.x, y: p.y } : null; }).filter(Boolean),
    };
  }).map((f, i, arr) => ({ ...f, transitionCounts: i < arr.length - 1 ? Math.max(0, arr[i + 1].beatIdx - f.beatIdx) : null }));
}

// Balance del elenco: mapa de ocupación (celdas de 1 m) y franjas adelante/centro/atrás por bailarín.
// "Adelante" = tercio más cercano al público (y alto), "atrás" = tercio del fondo. "Al centro" = franja central en X.
function castBalance(dancers, keyframes, duration, gridCols, gridRows, step = 0.1) {
  const tracks = dancerTracks(dancers, keyframes);
  const cols = Math.max(1, Math.round(gridCols)), rows = Math.max(1, Math.round(gridRows));
  const heat = Array.from({ length: rows }, () => new Array(cols).fill(0));
  const per = {};
  let maxHeat = 0;
  dancers.forEach((d) => {
    const st = { front: 0, middle: 0, back: 0, center: 0, n: 0 };
    if (tracks[d.id].length > 0) {
      for (let t = 0; t <= duration + 1e-6; t += step) {
        const p = interpSorted(tracks[d.id], t);
        const cx = Math.min(cols - 1, Math.max(0, Math.floor(p.x))), cy = Math.min(rows - 1, Math.max(0, Math.floor(p.y)));
        heat[cy][cx] += 1; if (heat[cy][cx] > maxHeat) maxHeat = heat[cy][cx];
        const yr = p.y / gridRows;
        if (yr >= 2 / 3) st.front++; else if (yr <= 1 / 3) st.back++; else st.middle++;
        if (Math.abs(p.x - gridCols / 2) <= gridCols / 6) st.center++;
        st.n++;
      }
    }
    const n = st.n || 1;
    per[d.id] = { front: st.front / n, middle: st.middle / n, back: st.back / n, center: st.center / n, samples: st.n };
  });
  const alerts = [];
  dancers.forEach((d) => {
    const p = per[d.id]; if (!p.samples) return;
    if (p.back >= 0.6) alerts.push({ type: 'warn', id: d.id, text: `${d.name} pasa el ${Math.round(p.back * 100)}% atrás` });
    if (p.center < 0.1 && dancers.length > 2) alerts.push({ type: 'warn', id: d.id, text: `${d.name} casi nunca está al centro` });
    if (d.role === 'principal' && p.front + p.middle >= 0.6) alerts.push({ type: 'ok', id: d.id, text: `${d.name} (principal) está ${Math.round((p.front + p.middle) * 100)}% adelante o en el medio` });
  });
  return { heat, maxHeat, per, alerts, cols, rows };
}

const FORMATION_PRESETS = [
  { id: 'line', name: 'Línea' },
  { id: 'twolines', name: 'Dos líneas' },
  { id: 'v', name: 'V' },
  { id: 'diagonal', name: 'Diagonal' },
  { id: 'circle', name: 'Círculo' },
  { id: 'block', name: 'Bloque' },
];

// Posiciones (en metros) de un preset para n bailarines, centradas en (cx, cy).
// spread = separación entre bailarines (m), rotationDeg = giro, openDeg = apertura de la V.
function presetSlots(kind, n, { cx, cy, spread = 1.2, rotationDeg = 0, openDeg = 60 } = {}) {
  const pts = [];
  if (n <= 0) return pts;
  if (kind === 'line') for (let i = 0; i < n; i++) pts.push({ x: (i - (n - 1) / 2) * spread, y: 0 });
  else if (kind === 'twolines') {
    const front = Math.ceil(n / 2), back = n - front;
    for (let i = 0; i < front; i++) pts.push({ x: (i - (front - 1) / 2) * spread, y: spread * 0.6 });
    for (let i = 0; i < back; i++) pts.push({ x: (i - (back - 1) / 2) * spread + (back < front ? 0 : spread / 2), y: -spread * 0.6 });
  } else if (kind === 'v') {
    const half = (openDeg / 2) * Math.PI / 180;
    pts.push({ x: 0, y: spread });
    for (let i = 1; i < n; i++) {
      const k = Math.ceil(i / 2), side = i % 2 === 1 ? -1 : 1;
      pts.push({ x: side * Math.sin(half) * k * spread, y: spread - Math.cos(half) * k * spread });
    }
    const minY = Math.min(...pts.map((p) => p.y)), maxY = Math.max(...pts.map((p) => p.y));
    pts.forEach((p) => { p.y -= (minY + maxY) / 2; });
  } else if (kind === 'diagonal') for (let i = 0; i < n; i++) { const t = i - (n - 1) / 2; pts.push({ x: t * spread * 0.8, y: -t * spread * 0.55 }); }
  else if (kind === 'circle') {
    const r = Math.max(spread, (n * spread) / (2 * Math.PI));
    for (let i = 0; i < n; i++) { const a = -Math.PI / 2 + (i * 2 * Math.PI) / n; pts.push({ x: Math.cos(a) * r, y: -Math.sin(a) * r }); }
  } else if (kind === 'block') {
    const perRow = Math.ceil(Math.sqrt(n * 1.5)), rowsN = Math.ceil(n / perRow);
    for (let i = 0; i < n; i++) { const r = Math.floor(i / perRow), c = i % perRow, inRow = r === rowsN - 1 ? n - r * perRow : perRow;
      pts.push({ x: (c - (inRow - 1) / 2) * spread + (r % 2 ? spread / 2 : 0) * (inRow === perRow ? 1 : 0), y: (r - (rowsN - 1) / 2) * spread * 0.9 }); }
  }
  const a = (rotationDeg * Math.PI) / 180, ca = Math.cos(a), sa = Math.sin(a);
  return pts.map((p) => ({ x: cx + p.x * ca - p.y * sa, y: cy + p.x * sa + p.y * ca }));
}

// Asignación óptima (método húngaro): reparte n bailarines en n lugares minimizando la suma de
// distancias al cuadrado — cada uno va a un lugar cercano y se evitan cruces innecesarios.
function hungarian(cost) {
  const n = cost.length;
  if (!n) return [];
  const INF = 1e18, u = new Array(n + 1).fill(0), v = new Array(n + 1).fill(0), p = new Array(n + 1).fill(0), way = new Array(n + 1).fill(0);
  for (let i = 1; i <= n; i++) {
    p[0] = i; let j0 = 0;
    const minv = new Array(n + 1).fill(INF), used = new Array(n + 1).fill(false);
    do {
      used[j0] = true; const i0 = p[j0]; let delta = INF, j1 = 0;
      for (let j = 1; j <= n; j++) if (!used[j]) {
        const cur = cost[i0 - 1][j - 1] - u[i0] - v[j];
        if (cur < minv[j]) { minv[j] = cur; way[j] = j0; }
        if (minv[j] < delta) { delta = minv[j]; j1 = j; }
      }
      for (let j = 0; j <= n; j++) { if (used[j]) { u[p[j]] += delta; v[j] -= delta; } else minv[j] -= delta; }
      j0 = j1;
    } while (p[j0] !== 0);
    do { const j1 = way[j0]; p[j0] = p[j1]; j0 = j1; } while (j0);
  }
  const res = new Array(n);
  for (let j = 1; j <= n; j++) if (p[j]) res[p[j] - 1] = j - 1;
  return res; // res[fila] = columna
}

// Lugares del preset ya ajustados para que entren en el escenario (con su número de lugar i)
function fittedPresetSlots(kind, n, opts, gridCols, gridRows) {
  let slots = presetSlots(kind, n, opts);
  if (!slots.length) return [];
  const minX = Math.min(...slots.map((p) => p.x)), maxX = Math.max(...slots.map((p) => p.x));
  const minY = Math.min(...slots.map((p) => p.y)), maxY = Math.max(...slots.map((p) => p.y));
  let dx = 0, dy = 0;
  if (minX < 0.5) dx = 0.5 - minX; else if (maxX > gridCols - 0.5) dx = gridCols - 0.5 - maxX;
  if (minY < 0.5) dy = 0.5 - minY; else if (maxY > gridRows - 0.5) dy = gridRows - 0.5 - maxY;
  return slots.map((p, i) => ({ x: Math.round((p.x + dx) * 10) / 10, y: Math.round((p.y + dy) * 10) / 10, i }));
}

// Quién va a cada lugar.
//  · automático: el reparto con menos recorrido total (opcional: el principal fijo en la punta / adelante al centro)
//  · manual: lo que eligió el usuario (lugar → bailarín); lo que falte se completa automáticamente
function assignPresetPositions(kind, dancersWithPos, opts, gridCols, gridRows, { mode = 'auto', pin = true, manual = {} } = {}) {
  const n = dancersWithPos.length;
  const slots = fittedPresetSlots(kind, n, opts, gridCols, gridRows);
  const result = {};
  const byId = new Map(dancersWithPos.map((d) => [d.id, d]));
  let freeSlots = slots.slice();
  let pending = dancersWithPos.slice();
  const take = (id, slot) => { result[id] = slot; freeSlots = freeSlots.filter((s) => s.i !== slot.i); pending = pending.filter((d) => d.id !== id); };
  if (mode === 'manual') {
    Object.entries(manual).forEach(([si, id]) => {
      const slot = slots.find((s) => s.i === Number(si));
      if (slot && byId.has(id) && !(id in result) && freeSlots.some((s) => s.i === slot.i)) take(id, slot);
    });
  } else if (pin) {
    const principal = dancersWithPos.find((d) => d.role === 'principal');
    if (principal && ['v', 'twolines', 'block', 'line'].includes(kind)) {
      // V: la punta (lugar 0). Línea, bloque, dos líneas: el lugar más centrado y adelante.
      let best = slots[0];
      if (kind !== 'v') best = slots.reduce((b, s) => (Math.abs(s.x - opts.cx) - s.y * 0.01 < Math.abs(b.x - opts.cx) - b.y * 0.01 ? s : b), slots[0]);
      take(principal.id, best);
    }
  }
  if (pending.length) {
    const cost = pending.map((d) => freeSlots.map((s) => { const dx = (d.x ?? opts.cx) - s.x, dy = (d.y ?? opts.cy) - s.y; return dx * dx + dy * dy; }));
    const pick = hungarian(cost);
    const pend = pending.slice(), fs = freeSlots.slice();
    pend.forEach((d, r) => { if (fs[pick[r]]) take(d.id, fs[pick[r]]); });
  }
  return result;
}

function convexHull(points) {
  const pts = points.slice().sort((a, b) => a.sx - b.sx || a.sy - b.sy);
  if (pts.length < 3) return pts;
  const cross = (o, a, b) => (a.sx - o.sx) * (b.sy - o.sy) - (a.sy - o.sy) * (b.sx - o.sx);
  const lower = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  upper.pop(); lower.pop();
  return lower.concat(upper);
}

// Detección de BPM por análisis de energía: mide la "fuerza" del audio en ventanas cortas,
// encuentra los picos (onsets — golpes, bombo, acentos) y busca el intervalo entre picos que
// más se repite. Es una heurística simple (no un algoritmo de nivel profesional), pero da un
// punto de partida real en vez de que el coreógrafo tenga que adivinar el BPM a mano.
// Safari en iPad reproduce mal un audio de varios MB en una URL "data:". Lo pasamos a un Blob en memoria.
// Coreo de ejemplo: 6 bailarines y 5 formaciones (para probar la app sin cargar nada).
function demoProject() {
  const D = [['A', '#ff5470', 'principal'], ['B', '#4dabf7', 'secundario'], ['C', '#51cf66', 'secundario'], ['D', '#ffd43b', 'secundario'], ['E', '#cc5de8', 'secundario'], ['F', '#ff922b', 'secundario']];
  const dancers = D.map(([name, color, role], i) => ({ id: i + 1, name, color, role, defaultSpeed: 1.5 }));
  const F = [
    [0, [[8, 7], [6, 7], [10, 7], [4, 7], [12, 7], [8, 8.5]]],
    [4, [[8, 6.5], [7, 5.5], [9, 5.5], [6, 4.5], [10, 4.5], [8, 3.5]]],
    [8, [[8, 5], [10, 5], [6, 5], [12, 5], [4, 5], [8, 3]]],
    [12, [[4, 3], [6, 4], [8, 5], [10, 6], [12, 7], [14, 8]]],
    [16, [[8, 7], [6, 6], [10, 6], [5, 4], [11, 4], [8, 4.5]]],
  ];
  const keyframes = [];
  F.forEach(([t, pos]) => pos.forEach(([x, y], i) => keyframes.push({ id: `demo-${t}-${i}`, entityType: 'dancer', entityId: i + 1, time: t, x, y, facing: 0, ...(t > 0 ? { ease: 'smooth' } : {}) })));
  keyframes.push({ id: 'demo-L1', entityType: 'light', entityId: 101, time: 0, x: 8, y: 5, intensity: 85 });
  return { songName: 'Coreo de ejemplo', duration: 24, bpm: 120, gridCols: 16, gridRows: 10, dancers, keyframes,
    lights: [{ id: 101, type: 'spot', name: 'Cenital', color: '#fff3bf', radius: 3, rigHeight: 6 }],
    stageElements: [{ id: 'p1', type: 'platform', name: 'Tarima central', x: 5.5, y: 0.6, w: 5, d: 1.6, z: 1.2, rot: 0 }],
    screens: [{ id: 'sc1', side: 'back', width: 8, height: 4 }], generalNotes: '' };
}

function dataUrlToObjectUrl(dataUrl) {
  try {
    const m = /^data:([^;,]*)(;base64)?,/.exec(dataUrl || '');
    if (!m) return dataUrl;
    const body = dataUrl.slice(m[0].length);
    let bytes;
    if (m[2]) { const bin = atob(body); bytes = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i); }
    else bytes = new TextEncoder().encode(decodeURIComponent(body));
    return URL.createObjectURL(new Blob([bytes], { type: m[1] || 'audio/mpeg' }));
  } catch (e) { return dataUrl; }
}

async function detectBPM(file) {
  try {
    const arrayBuffer = await file.arrayBuffer();
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    const ctx = new AudioCtx();
    const audioBuffer = await new Promise((resolve, reject) => {
      const maybePromise = ctx.decodeAudioData(arrayBuffer.slice(0), resolve, reject);
      if (maybePromise && typeof maybePromise.then === 'function') maybePromise.then(resolve, reject);
    });
    const data = audioBuffer.getChannelData(0);
    const sampleRate = audioBuffer.sampleRate;
    const windowSize = 1024;
    const numWindows = Math.floor(data.length / windowSize);
    if (numWindows < 200) { if (ctx.close) ctx.close(); return null; }
    const energies = new Float32Array(numWindows);
    for (let w = 0; w < numWindows; w++) {
      let sum = 0;
      const start = w * windowSize;
      for (let i = 0; i < windowSize; i++) { const s = data[start + i]; sum += s * s; }
      energies[w] = Math.sqrt(sum / windowSize);
    }
    const smoothWindow = Math.max(4, Math.round(sampleRate / windowSize)); // ~1s de ventana móvil
    const onsets = [];
    for (let w = 2; w < numWindows - 2; w++) {
      const lo = Math.max(0, w - smoothWindow), hi = Math.min(numWindows, w + smoothWindow);
      let localAvg = 0;
      for (let k = lo; k < hi; k++) localAvg += energies[k];
      localAvg /= (hi - lo);
      const threshold = localAvg * 1.3 + 0.0008;
      if (energies[w] > threshold && energies[w] > energies[w - 1] && energies[w] >= energies[w + 1]) {
        onsets.push((w * windowSize) / sampleRate);
      }
    }
    if (onsets.length < 8) { if (ctx.close) ctx.close(); return null; }
    const intervals = [];
    for (let i = 1; i < onsets.length; i++) {
      const iv = onsets[i] - onsets[i - 1];
      if (iv > 0.25 && iv < 1.4) intervals.push(iv); // ~43–240 BPM por intervalo simple
    }
    if (intervals.length < 6) { if (ctx.close) ctx.close(); return null; }
    const bins = {};
    intervals.forEach((iv) => {
      const bpmVal = Math.round(60 / iv);
      if (bpmVal >= 60 && bpmVal <= 200) bins[bpmVal] = (bins[bpmVal] || 0) + 1;
    });
    let best = null, bestCount = 0;
    Object.entries(bins).forEach(([b, c]) => { if (c > bestCount) { bestCount = c; best = Number(b); } });
    if (ctx.close) ctx.close();
    if (!best) return null;
    // Corrección simple de error de octava: si el candidato es muy lento y su doble también
    // tiene buena presencia, es más probable que el doble sea el BPM real (bombo cada 2 tiempos).
    const doubleBpm = best * 2;
    if (best < 80 && bins[doubleBpm] && bins[doubleBpm] > bestCount * 0.4) return doubleBpm;
    return best;
  } catch (e) {
    return null;
  }
}

// Helpers de almacenamiento de EQUIPO a nivel de módulo — los usan tanto el modo Coreógrafo
// como el modo Bailarín, así los dos "hablan" con exactamente los mismos datos compartidos.
async function listTeamProjects() {
  if (typeof window === 'undefined' || !window.storage) return [];
  try {
    const list = await window.storage.list('team-project:', true);
    const keys = list?.keys || [];
    const items = [];
    for (const key of keys) {
      try {
        const res = await window.storage.get(key, true);
        if (res?.value) {
          const parsed = JSON.parse(res.value);
          items.push({ id: key.replace('team-project:', ''), name: parsed.name || key, updatedAt: parsed.updatedAt || 0 });
        }
      } catch (e) { /* entrada corrupta, se ignora */ }
    }
    items.sort((a, b) => b.updatedAt - a.updatedAt);
    return items;
  } catch (e) {
    return [];
  }
}
async function getTeamProject(id) {
  if (typeof window === 'undefined' || !window.storage) return null;
  try {
    const res = await window.storage.get(`team-project:${id}`, true);
    return res?.value ? JSON.parse(res.value) : null;
  } catch (e) {
    return null;
  }
}

// Un SHOW es solo una lista ordenada de piezas ya existentes (cada pieza sigue siendo un
// team-project normal) — así no duplicamos nada de la lógica de guardado que ya funciona.
async function listShows() {
  if (typeof window === 'undefined' || !window.storage) return [];
  try {
    const list = await window.storage.list('show:', true);
    const keys = list?.keys || [];
    const items = [];
    for (const key of keys) {
      try {
        const res = await window.storage.get(key, true);
        if (res?.value) {
          const parsed = JSON.parse(res.value);
          items.push({ id: key.replace('show:', ''), name: parsed.name || key, pieceIds: parsed.pieceIds || [], bitacora: parsed.bitacora || { events: [] }, updatedAt: parsed.updatedAt || 0 });
        }
      } catch (e) { /* entrada corrupta, se ignora */ }
    }
    items.sort((a, b) => b.updatedAt - a.updatedAt);
    return items;
  } catch (e) {
    return [];
  }
}
async function getShow(id) {
  if (typeof window === 'undefined' || !window.storage) return null;
  try {
    const res = await window.storage.get(`show:${id}`, true);
    return res?.value ? JSON.parse(res.value) : null;
  } catch (e) {
    return null;
  }
}

export default function ChoreographyApp() {
  const [step, setStep] = useState(1);
  useEffect(() => {
    if (step !== 3) return;
    let pref = null;
    try { pref = window.localStorage.getItem('coreus-stage-mode'); } catch (e) { /* nada */ }
    const touch = typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    if (pref === '1' || (pref === null && touch)) { setStageFocus(true); setInspectorOpen(window.innerWidth >= 1080); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);
  const [stageElements, setStageElements] = useState([
    { id: 'e1', type: 'platform', name: 'Tarima central', x: 6, y: 1, w: 4, d: 2, z: 1.5 },
    { id: 'e2', type: 'ramp', name: 'Rampa', x: 10, y: 1, w: 2, d: 2, z: 1.5, dir: 'W' },
  ]);
  const [dancers, setDancers] = useState([
    { id: 1, name: 'A', color: DANCER_COLORS[0], role: 'principal', defaultSpeed: 1.5 },
    { id: 2, name: 'B', color: DANCER_COLORS[1], role: 'secundario', defaultSpeed: 1.5 },
  ]);
  const [lights, setLights] = useState([
    { id: 101, name: 'Cenital', color: '#fff3bf', type: 'spot', radius: 3, rigHeight: 6 },
  ]);
  const [keyframes, setKeyframes] = useState([
    { id: 's1', entityType: 'dancer', entityId: 1, time: 0, x: 6, y: 7 },
    { id: 's2', entityType: 'dancer', entityId: 2, time: 0, x: 10, y: 7 },
    { id: 's3', entityType: 'light', entityId: 101, time: 0, x: 8, y: 5, intensity: 80 },
  ]);
  const [currentTime, setCurrentTime] = useState(0);
  // Ref con el tiempo actual: los arrastres (GRABAR) registran listeners una sola vez y necesitan el tiempo vivo, no el del inicio del gesto.
  const currentTimeRef = useRef(0);
  currentTimeRef.current = currentTime;
  const [duration, setDuration] = useState(60);
  const [playing, setPlaying] = useState(false);
  const [selected, setSelected] = useState({ type: 'dancer', id: 1 });
  const [audioUrl, setAudioUrl] = useState(null);
  const [songName, setSongName] = useState('');
  const [gridCols, setGridCols] = useState(16);
  const [gridRows, setGridRows] = useState(10);
  const [screens, setScreens] = useState([
    { id: 'sc1', side: 'back', width: 8, height: 4 },
  ]);
  const [showTrails, setShowTrails] = useState(true);
  const [viewMode, setViewMode] = useState('cenital');
  const [showHelp, setShowHelp] = useState(false);
  const [stageFocus, setStageFocus] = useState(false); // escenario grande: oculta encabezado y pie (útil en tablet apaisada)
  const [presetSheet, setPresetSheet] = useState(null); // { kind, spread, rot, open, cx, cy } mientras la hoja de formaciones está abierta
  const [showNextGhost, setShowNextGhost] = useState(true); // fantasma de la próxima marca de cada bailarín
  const [magnet, setMagnet] = useState(false); // imán: las marcas nuevas se pegan al count más cercano
  const [showBalance, setShowBalance] = useState(false);
  const [showStrip, setShowStrip] = useState(() => (typeof window !== 'undefined' ? window.innerHeight >= 1000 : true)); // en tablets arranca plegada para no achicar el escenario
  const [crossIdx, setCrossIdx] = useState(0);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  // ---- Movimiento fluido ----
  const [tool, setTool] = useState('mover'); // 'mover' (arrastrar) | 'lazo' (elegir varios) | 'trazo' (dibujar el recorrido)
  const [gridSnap, setGridSnap] = useState(true); // imán a la grilla: 0,5 m (si no, 10 cm)
  const [transSheet, setTransSheet] = useState(null); // { mode, counts, stagger, smooth } mientras la hoja de transición está abierta
  const [timeUnit, setTimeUnitState] = useState(() => { try { return window.localStorage.getItem('coreus-time-unit') || 'counts'; } catch (e) { return 'counts'; } });
  const setTimeUnit = (u) => { setTimeUnitState(u); try { window.localStorage.setItem('coreus-time-unit', u); } catch (e) { /* nada */ } };
  const [topH, setTopH] = useState(0);
  const [topEl, setTopEl] = useState(null);
  useEffect(() => {
    if (!topEl || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setTopH(topEl.offsetHeight));
    ro.observe(topEl); setTopH(topEl.offsetHeight);
    return () => ro.disconnect();
  }, [topEl]);
  const hadSavedRef = useRef(false);
  const [moreOpen, setMoreOpen] = useState(false); // menú MÁS de la barra de herramientas
  const [insFacing, setInsFacing] = useState(false);
  const [insFine, setInsFine] = useState(false);
  const [dockH, setDockH] = useState(0);
  const [dockEl, setDockEl] = useState(null);
  useEffect(() => {
    if (!dockEl || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setDockH(dockEl.offsetHeight));
    ro.observe(dockEl); setDockH(dockEl.offsetHeight);
    return () => ro.disconnect();
  }, [dockEl]);
  // En tablet (pantalla táctil), el paso 3 arranca en modo escenario. Si el usuario prefiere la vista
  // clásica, se recuerda en este dispositivo.
  const enterStageMode = (on) => {
    setStageFocus(on);
    try { window.localStorage.setItem('coreus-stage-mode', on ? '1' : '0'); } catch (e) { /* nada */ }
  };
  const [recording, setRecording] = useState(false);
  const [history, setHistory] = useState([]);
  const [freeAzimuth, setFreeAzimuth] = useState(35);
  const [freeElevation, setFreeElevation] = useState(32);
  const [collapsedSegments, setCollapsedSegments] = useState({});
  const [syncTarget, setSyncTarget] = useState({}); // dancerId -> id del bailarín de referencia elegido
  const [mirrorPair, setMirrorPair] = useState({}); // dancerId -> id de la pareja espejada
  const [mirrorAxis, setMirrorAxisMap] = useState({}); // dancerId -> 'vertical' | 'horizontal'
  const [quantizeOnRecord, setQuantizeOnRecord] = useState(false);
  const [layoutMode, setLayoutMode] = useState('desktop');
  const { isMobile, isTablet, isDesktop, width: vpWidth, height: vpHeight } = useViewport();
  const compact = isMobile || isTablet; // por debajo de esto, los paneles pasan a ser cajones
  const [mainEl, setMainEl] = useState(null);
  const [mainH, setMainH] = useState(0);
  useEffect(() => {
    if (!mainEl || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setMainH(mainEl.clientHeight));
    ro.observe(mainEl); setMainH(mainEl.clientHeight);
    return () => ro.disconnect();
  }, [mainEl]);
  const [openDrawer, setOpenDrawer] = useState(null); // null | 'left' | 'right' — cuál cajón está abierto en mobile/tablet
  const [teamProjects, setTeamProjects] = useState([]);
  const [teamLoading, setTeamLoading] = useState(false);
  const [currentTeamProjectId, setCurrentTeamProjectId] = useState(null);
  const [shows, setShows] = useState([]);
  const [showsLoading, setShowsLoading] = useState(false);
  const [currentShowId, setCurrentShowId] = useState(null);
  const [currentPieceIndex, setCurrentPieceIndex] = useState(0);
  const [newShowName, setNewShowName] = useState('');
  const [showBitacoraPanel, setShowBitacoraPanel] = useState(false);
  const [bitacoraShowId, setBitacoraShowId] = useState(null);
  const [bitacoraDraft, setBitacoraDraft] = useState(null); // evento en edición/creación, o null
  const [showTeamPanel, setShowTeamPanel] = useState(false);
  const [appMode, setAppMode] = useState('coreografo'); // 'coreografo' | 'bailarin'
  const [teamSaveName, setTeamSaveName] = useState('');
  const [generalNotes, setGeneralNotes] = useState('');
  const [audioDataUrl, setAudioDataUrl] = useState(null); // audio embebido: viaja con guardar/equipo/exportar
  const [audioStatus, setAudioStatus] = useState(null); // mensaje transitorio sobre el estado del audio
  const [detectingBpm, setDetectingBpm] = useState(false);
  const [future, setFuture] = useState([]); // pila de "rehacer"
  const [saveStatus, setSaveStatus] = useState('idle'); // idle | saving | saved | error
  const [restoredBanner, setRestoredBanner] = useState(false);
  const [bpm, setBpm] = useState(120);
  const [showCounts, setShowCounts] = useState(false);
  const [showAllTrails, setShowAllTrails] = useState(false);
  const [formationMode, setFormationMode] = useState(false);
  const [formationIds, setFormationIds] = useState([]);
  const [loopA, setLoopA] = useState(null);
  const [loopB, setLoopB] = useState(null);
  const [loopEnabled, setLoopEnabled] = useState(false);
  const [deleteFeedback, setDeleteFeedback] = useState(null);
  // Aviso grande y visible de lo que pasó al tocar un botón (borrar, deshacer, rehacer)
  const [toast, setToast] = useState(null); // { text, kind: 'ok'|'warn'|'info', actionLabel?, action? }
  const toastTimerRef = useRef(null);
  const showToast = (text, kind = 'info', actionLabel = null, action = null, ms = 3200) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast({ text, kind, actionLabel, action });
    toastTimerRef.current = setTimeout(() => setToast(null), ms);
  };

  const audioRef = useRef(null);
  const audioFailedRef = useRef(false);
  const audioUrlRef = useRef(null);
  audioUrlRef.current = audioUrl;
  const lastFrameRef = useRef(0);
  const stageRef = useRef(null);
  const lastSampleRef = useRef(0);
  const recordSessionRef = useRef(null); // { type, id, startTime } — para simplificar el trazo al soltar

  const snapshotState = () => ({
    stageElements: JSON.parse(JSON.stringify(stageElements)),
    dancers: JSON.parse(JSON.stringify(dancers)),
    lights: JSON.parse(JSON.stringify(lights)),
    keyframes: JSON.parse(JSON.stringify(keyframes)),
    screens: JSON.parse(JSON.stringify(screens)),
    gridCols, gridRows,
  });

  const applySnapshot = (snap) => {
    setStageElements(snap.stageElements);
    setDancers(snap.dancers);
    setLights(snap.lights);
    setKeyframes(snap.keyframes);
    if (snap.screens) setScreens(snap.screens);
    if (snap.gridCols) setGridCols(snap.gridCols);
    if (snap.gridRows) setGridRows(snap.gridRows);
  };

  const pushHistory = () => {
    setHistory((h) => {
      const next = [...h, snapshotState()];
      if (next.length > 40) next.shift();
      return next;
    });
    setFuture([]); // cualquier acción nueva invalida la pila de "rehacer"
  };

  // Deshacer / rehacer sin efectos dentro de los "updaters" de React (más firme en tablets y en modo concurrente)
  const undo = () => {
    if (history.length === 0) {
      showToast('No hay nada para deshacer (el historial empieza cada vez que abrís la app)', 'warn');
      return;
    }
    const last = history[history.length - 1];
    setFuture((f) => [...f, snapshotState()].slice(-40));
    setHistory(history.slice(0, -1));
    applySnapshot(last);
    showToast('↶ Deshecho', 'ok', 'REHACER', () => redoRef.current && redoRef.current(), 2200);
  };

  const redo = () => {
    if (future.length === 0) {
      showToast('No hay nada para rehacer', 'warn');
      return;
    }
    const next = future[future.length - 1];
    setHistory((h) => [...h, snapshotState()].slice(-40));
    setFuture(future.slice(0, -1));
    applySnapshot(next);
    showToast('↷ Rehecho', 'ok', null, null, 1800);
  };
  const redoRef = useRef(null);
  redoRef.current = redo;
  const undoRef = useRef(null);
  undoRef.current = undo;

  // ---- Guardado ----
  // 1) Autoguardado silencioso en window.storage (disponible dentro de Artifacts de Claude.ai).
  // 2) Exportar/Importar a archivo .json: funciona en CUALQUIER entorno (artifact o app standalone),
  //    así el trabajo nunca depende de que el navegador no se cierre.
  const hasArtifactStorage = typeof window !== 'undefined' && !!window.storage;
  const saveTimerRef = useRef(null);
  const restoreDoneRef = useRef(false);

  const buildProjectData = () => ({
    version: 1,
    songName, duration, bpm,
    gridCols, gridRows, screens,
    stageElements, dancers, lights, keyframes,
    generalNotes,
    audioDataUrl: audioDataUrl || undefined, // solo si entró bajo el límite de tamaño
  });

  const loadProjectData = (data) => {
    pushHistory();
    setFormationIds([]); setFormationMode(false); setTool('mover'); // un grupo del proyecto anterior no aplica al nuevo
    if (data.stageElements) setStageElements(data.stageElements);
    if (data.dancers) setDancers(data.dancers);
    if (data.lights) setLights(data.lights);
    if (data.keyframes) setKeyframes(data.keyframes);
    if (data.screens) setScreens(data.screens);
    if (typeof data.gridCols === 'number') setGridCols(data.gridCols);
    if (typeof data.gridRows === 'number') setGridRows(data.gridRows);
    if (typeof data.duration === 'number') setDuration(data.duration);
    if (typeof data.bpm === 'number') setBpm(data.bpm);
    if (typeof data.songName === 'string') setSongName(data.songName);
    if (typeof data.generalNotes === 'string') setGeneralNotes(data.generalNotes);
    if (typeof data.audioDataUrl === 'string') { setAudioDataUrl(data.audioDataUrl); setAudioUrl(dataUrlToObjectUrl(data.audioDataUrl)); }
  };

  // Restaurar autoguardado al abrir (una sola vez)
  useEffect(() => {
    if (!hasArtifactStorage) return;
    (async () => {
      try {
        const result = await window.storage.get('choreo-autosave', false);
        if (result?.value) {
          const data = JSON.parse(result.value);
          loadProjectData(data);
          hadSavedRef.current = true;
          showToast('✓ Abrimos tu última coreo guardada', 'ok', null, null, 2200);
        }
      } catch (e) {
        // No había autoguardado previo, o falló la lectura — arranca en blanco, sin romper nada.
      }
      restoreDoneRef.current = true;
      try { if (!window.localStorage.getItem('coreus-welcome-seen')) setWelcome({ hasSaved: hadSavedRef.current }); } catch (e) { /* nada */ }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Autoguardar (debounced) cada vez que cambia algo relevante del proyecto
  useEffect(() => {
    if (!hasArtifactStorage) return;
    if (!restoreDoneRef.current) return; // nunca guardar el proyecto vacío antes de terminar de leer el guardado
    setSaveStatus('saving');
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(async () => {
      try {
        await window.storage.set('choreo-autosave', JSON.stringify(buildProjectData()), false);
        setSaveStatus('saved');
      } catch (e) {
        setSaveStatus('error');
      }
    }, 800);
    return () => { if (saveTimerRef.current) clearTimeout(saveTimerRef.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stageElements, dancers, lights, keyframes, screens, gridCols, gridRows, duration, bpm, songName]);

  const exportProject = () => {
    const data = buildProjectData();
    const json = JSON.stringify(data, null, 2);
    const fileName = `${(songName || 'coreografia').replace(/[^a-z0-9-_]+/gi, '_')}.json`;
    const blob = new Blob([json], { type: 'application/json' });
    // iPad/iPhone (sobre todo instalada como app): una descarga directa abre el archivo en una
    // pantalla sin botón para volver. Ahí usamos el menú Compartir → "Guardar en Archivos".
    const isIOS = typeof navigator !== 'undefined' && (/iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
    if (isIOS && typeof File !== 'undefined' && navigator.canShare) {
      try {
        const file = new File([json], fileName, { type: 'application/json' });
        if (navigator.canShare({ files: [file] })) {
          navigator.share({ files: [file], title: fileName }).catch(() => {});
          return;
        }
      } catch (e) { /* sigue con la descarga normal */ }
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 30000); // Safari necesita el enlace vivo un rato
  };

  const importProject = (file) => {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = JSON.parse(reader.result);
        loadProjectData(data);
      } catch (e) {
        window.alert('El archivo no tiene un formato válido de coreografía (.json exportado desde esta app).');
      }
    };
    reader.readAsText(file);
  };

  // ---- Proyectos del EQUIPO (almacenamiento compartido: lo ve cualquiera que use este link) ----
  const slugify = (name) => name.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'sin-nombre';

  const refreshTeamProjects = async () => {
    if (!hasArtifactStorage) return;
    setTeamLoading(true);
    setTeamProjects(await listTeamProjects());
    setTeamLoading(false);
  };

  const saveToTeam = async (name) => {
    if (!hasArtifactStorage || !name?.trim()) return;
    const id = slugify(name);
    const data = { ...buildProjectData(), name: name.trim(), updatedAt: Date.now() };
    await window.storage.set(`team-project:${id}`, JSON.stringify(data), true);
    setCurrentTeamProjectId(id);
    await refreshTeamProjects();
  };

  const loadFromTeam = async (id) => {
    if (!hasArtifactStorage) return;
    const data = await getTeamProject(id);
    if (data) {
      loadProjectData(data);
      setCurrentTeamProjectId(id);
    } else {
      window.alert('No se pudo abrir ese proyecto del equipo.');
    }
  };

  const deleteFromTeam = async (id) => {
    if (!hasArtifactStorage) return;
    if (!window.confirm('¿Borrar este proyecto para TODO el equipo? No se puede deshacer.')) return;
    await window.storage.delete(`team-project:${id}`, true);
    if (currentTeamProjectId === id) setCurrentTeamProjectId(null);
    await refreshTeamProjects();
  };

  // ---- SHOWS: agrupan piezas (team-projects) ya guardadas, en un orden, para navegar juntas ----
  const refreshShows = async () => {
    if (!hasArtifactStorage) return;
    setShowsLoading(true);
    setShows(await listShows());
    setShowsLoading(false);
  };

  const createShow = async (name) => {
    if (!hasArtifactStorage || !name?.trim()) return;
    const id = slugify(name);
    await window.storage.set(`show:${id}`, JSON.stringify({ name: name.trim(), pieceIds: [], updatedAt: Date.now() }), true);
    await refreshShows();
    return id;
  };

  const deleteShow = async (id) => {
    if (!hasArtifactStorage) return;
    if (!window.confirm('¿Borrar este show? Las piezas individuales NO se borran, solo la lista que las agrupa.')) return;
    await window.storage.delete(`show:${id}`, true);
    if (currentShowId === id) { setCurrentShowId(null); setCurrentPieceIndex(0); }
    await refreshShows();
  };

  // Guarda el trabajo actual como una pieza nueva del equipo Y la agrega al show en un solo paso
  const addCurrentAsPieceToShow = async (showId, pieceName) => {
    if (!hasArtifactStorage || !pieceName?.trim()) return;
    await saveToTeam(pieceName);
    const pieceId = slugify(pieceName);
    const show = await getShow(showId);
    if (!show) return;
    const pieceIds = [...(show.pieceIds || []), pieceId];
    await window.storage.set(`show:${showId}`, JSON.stringify({ ...show, pieceIds, updatedAt: Date.now() }), true);
    setCurrentShowId(showId);
    setCurrentPieceIndex(pieceIds.length - 1);
    await refreshShows();
  };

  // Agrega una pieza que YA existe en "team-project" a un show, sin crear nada nuevo
  const addExistingProjectToShow = async (showId, pieceId) => {
    if (!hasArtifactStorage || !pieceId) return;
    const show = await getShow(showId);
    if (!show) return;
    if ((show.pieceIds || []).includes(pieceId)) return;
    const pieceIds = [...(show.pieceIds || []), pieceId];
    await window.storage.set(`show:${showId}`, JSON.stringify({ ...show, pieceIds, updatedAt: Date.now() }), true);
    await refreshShows();
  };

  const removePieceFromShow = async (showId, pieceId) => {
    if (!hasArtifactStorage) return;
    const show = await getShow(showId);
    if (!show) return;
    const pieceIds = (show.pieceIds || []).filter((id) => id !== pieceId);
    await window.storage.set(`show:${showId}`, JSON.stringify({ ...show, pieceIds, updatedAt: Date.now() }), true);
    await refreshShows();
  };

  const movePieceInShow = async (showId, index, dir) => {
    if (!hasArtifactStorage) return;
    const show = await getShow(showId);
    if (!show) return;
    const pieceIds = [...(show.pieceIds || [])];
    const j = index + dir;
    if (j < 0 || j >= pieceIds.length) return;
    [pieceIds[index], pieceIds[j]] = [pieceIds[j], pieceIds[index]];
    await window.storage.set(`show:${showId}`, JSON.stringify({ ...show, pieceIds, updatedAt: Date.now() }), true);
    await refreshShows();
  };

  // Abre la pieza en la posición `index` del show — pide confirmación si hay trabajo sin guardar
  const openShowPiece = async (showId, index) => {
    const show = shows.find((s) => s.id === showId) || await getShow(showId);
    if (!show || !show.pieceIds[index]) return;
    if (!window.confirm('¿Abrir esta pieza del show? Lo que no hayas guardado del trabajo actual se pierde.')) return;
    const pieceId = show.pieceIds[index];
    await loadFromTeam(pieceId);
    setCurrentShowId(showId);
    setCurrentPieceIndex(index);
  };

  const goToAdjacentPiece = async (dir) => {
    if (!currentShowId) return;
    const show = shows.find((s) => s.id === currentShowId);
    if (!show) return;
    const nextIndex = currentPieceIndex + dir;
    if (nextIndex < 0 || nextIndex >= show.pieceIds.length) return;
    if (!window.confirm(`¿Ir a la pieza ${nextIndex + 1} de ${show.pieceIds.length}? Lo que no hayas guardado se pierde.`)) return;
    await loadFromTeam(show.pieceIds[nextIndex]);
    setCurrentPieceIndex(nextIndex);
  };

  // ---- BITÁCORA: fechas de ensayo/presentación por SHOW, con notas para bailarines y privadas ----
  const saveBitacoraEvent = async (showId, event) => {
    if (!hasArtifactStorage) return;
    const show = await getShow(showId);
    if (!show) return;
    const events = show.bitacora?.events || [];
    const idx = events.findIndex((e) => e.id === event.id);
    const nextEvents = idx >= 0 ? events.map((e) => (e.id === event.id ? event : e)) : [...events, event];
    await window.storage.set(`show:${showId}`, JSON.stringify({ ...show, bitacora: { events: nextEvents }, updatedAt: Date.now() }), true);
    await refreshShows();
  };
  const deleteBitacoraEvent = async (showId, eventId) => {
    if (!hasArtifactStorage) return;
    if (!window.confirm('¿Borrar esta fecha de la bitácora?')) return;
    const show = await getShow(showId);
    if (!show) return;
    const events = (show.bitacora?.events || []).filter((e) => e.id !== eventId);
    await window.storage.set(`show:${showId}`, JSON.stringify({ ...show, bitacora: { events }, updatedAt: Date.now() }), true);
    await refreshShows();
  };

  const newProject = () => {
    if (!window.confirm('¿Empezar un proyecto en blanco? Lo que no hayas guardado (ni exportado ni guardado al equipo) se pierde.')) return;
    pushHistory();
    setStageElements([]);
    setDancers([]);
    setLights([]);
    setKeyframes([]);
    setScreens([]);
    setGridCols(16);
    setGridRows(10);
    setDuration(60);
    setBpm(120);
    setSongName('');
    setCurrentTeamProjectId(null);
    setCurrentShowId(null);
    setCurrentPieceIndex(0);
    setSelected(null);
  };

  useEffect(() => {
    if (!playing) return;
    let raf;
    lastFrameRef.current = performance.now();
    const tick = (now) => {
      const dt = (now - lastFrameRef.current) / 1000;
      lastFrameRef.current = now;
      const au = audioRef.current;
      const useAudio = au && audioUrlRef.current && !au.error && !audioFailedRef.current;
      setCurrentTime((t) => {
        let nt;
        if (useAudio) {
          // Con canción: la canción manda el tiempo. Mientras arranca o carga (iPad tarda un poco), se espera.
          nt = (!au.paused && au.readyState >= 2) ? au.currentTime : t;
        } else {
          nt = t + dt;
        }
        if (!recording && loopEnabled && loopA !== null && loopB !== null && loopB > loopA && nt >= loopB) {
          if (useAudio) { try { au.currentTime = loopA; } catch (e) {} }
          return loopA;
        }
        if (nt >= duration) { setPlaying(false); if (recording) stopRecordingAndSimplify(); return duration; }
        return nt;
      });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, duration, loopEnabled, loopA, loopB, recording]);

  useEffect(() => {
    const a = audioRef.current;
    if (!a || !audioUrl) return;
    if (playing) { audioFailedRef.current = false; a.play().catch(() => { audioFailedRef.current = true; }); } else a.pause();
  }, [playing, audioUrl]);

  useEffect(() => {
    const a = audioRef.current;
    if (!a || !audioUrl) return;
    // Pausado: la canción sigue al cursor. Sonando: sólo si hubo un salto grande (tocar la barra, loop).
    const diff = Math.abs(a.currentTime - currentTime);
    if ((!playing && diff > 0.05) || (playing && diff > 1.2)) {
      try { a.currentTime = currentTime; } catch {}
    }
  }, [currentTime, audioUrl, playing]);

  useEffect(() => {
    const onKey = (e) => {
      const tag = e.target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.code === 'Space' && step === 3) { e.preventDefault(); setPlaying((p) => !p); }
      if (e.key === 'Delete' && selected && selected.type !== 'stage') deleteCurrentKeyframe();
      if ((e.key === 'z' || e.key === 'Z') && (e.ctrlKey || e.metaKey) && !e.shiftKey) { e.preventDefault(); if (undoRef.current) undoRef.current(); }
      if (((e.key === 'z' || e.key === 'Z') && (e.ctrlKey || e.metaKey) && e.shiftKey) || ((e.key === 'y' || e.key === 'Y') && (e.ctrlKey || e.metaKey))) { e.preventDefault(); if (redoRef.current) redoRef.current(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selected, currentTime, keyframes, step, history, future]);

  const interp = (entityType, entityId, time) => {
    const kfs = keyframes
      .filter((k) => k.entityType === entityType && k.entityId === entityId)
      .sort((a, b) => a.time - b.time);
    if (kfs.length === 0) return null;
    if (time <= kfs[0].time) return { ...kfs[0] };
    if (time >= kfs[kfs.length - 1].time) return { ...kfs[kfs.length - 1] };
    for (let i = 0; i < kfs.length - 1; i++) {
      if (time >= kfs[i].time && time <= kfs[i + 1].time) {
        // "ease" y "win" viven en el keyframe de LLEGADA (suave / ventana de movimiento).
        const t = segProgress(kfs[i], kfs[i + 1], time);
        // "curveX/curveY" también vive en el keyframe de LLEGADA: si existe, el tramo es un
        // arco (Bézier) en vez de una línea recta — el bailarín puede rodear a alguien, entrar
        // en diagonal, etc.
        let out;
        if (typeof kfs[i + 1].curveX === 'number' && typeof kfs[i + 1].curveY === 'number') {
          const p = bezierPoint(kfs[i].x, kfs[i].y, kfs[i + 1].curveX, kfs[i + 1].curveY, kfs[i + 1].x, kfs[i + 1].y, t);
          out = { x: p.x, y: p.y };
        } else {
          out = {
            x: kfs[i].x + (kfs[i + 1].x - kfs[i].x) * t,
            y: kfs[i].y + (kfs[i + 1].y - kfs[i].y) * t,
          };
        }
        if ('intensity' in kfs[i] || 'intensity' in kfs[i + 1]) {
          const a = kfs[i].intensity ?? 100;
          const b = kfs[i + 1].intensity ?? 100;
          out.intensity = a + (b - a) * t;
        }
        return out;
      }
    }
    return { ...kfs[0] };
  };

  const setKeyframe = (entityType, entityId, x, y, extras = {}) => {
    const currentTime = currentTimeRef.current;
    setKeyframes((prev) => {
      const tol = 0.04;
      const idx = prev.findIndex(
        (k) => k.entityType === entityType && k.entityId === entityId && Math.abs(k.time - currentTime) < tol
      );
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = { ...copy[idx], x, y, ...extras };
        return copy;
      }
      const kf = { id: `${Date.now()}-${Math.random()}`, entityType, entityId, time: currentTime, x, y, ...extras };
      if (entityType === 'light' && !('intensity' in kf)) kf.intensity = 100;
      return [...prev, kf];
    });
  };

  const deleteCurrentKeyframe = () => {
    if (!selected || selected.type === 'stage') {
      showToast('Primero elegí un bailarín o una luz (☰ ELENCO o 💡 LUCES)', 'warn');
      return;
    }
    const RADIUS = 0.5; // segundos: busca la marca más cercana, no exige estar exactamente encima
    const who = selected.type === 'dancer' ? (dancers.find((d) => d.id === selected.id)?.name || 'el bailarín') : (lights.find((l) => l.id === selected.id)?.name || 'la luz');
    const candidates = keyframes.filter((k) => k.entityType === selected.type && k.entityId === selected.id);
    if (candidates.length === 0) {
      showToast(`${who} no tiene marcas todavía`, 'warn');
      return;
    }
    let nearest = null, nearestDist = Infinity;
    for (const k of candidates) {
      const dist = Math.abs(k.time - currentTime);
      if (dist < nearestDist) { nearestDist = dist; nearest = k; }
    }
    if (!nearest || nearestDist > RADIUS) {
      const target = nearest;
      showToast(`No hay una marca de ${who} en ${fmt(currentTime)}. La más cercana está en ${fmt(target.time)}.`, 'warn',
        'IR A ESA MARCA', () => { setPlaying(false); setCurrentTime(target.time); }, 5000);
      return;
    }
    pushHistory();
    setKeyframes((kfs) => kfs.filter((k) => k.id !== nearest.id));
    showToast(`✕ Marca de ${who} en ${fmt(nearest.time)} borrada`, 'ok', 'DESHACER', () => undoRef.current && undoRef.current(), 4000);
  };

  const stagePointFromClient = (clientX, clientY, snapStep = 0.5) => {
    const svg = stageRef.current;
    if (!svg) return null;
    const pt = svg.createSVGPoint();
    pt.x = clientX; pt.y = clientY;
    const ctm = svg.getScreenCTM();
    if (!ctm) return null;
    const cursor = pt.matrixTransform(ctm.inverse());
    const inv = 1 / snapStep;
    const gx = Math.max(0, Math.min(gridCols, Math.round(cursor.x * inv) / inv));
    const gy = Math.max(0, Math.min(gridRows, Math.round(cursor.y * inv) / inv));
    return { gx, gy };
  };

  const handleStagePoint = (clientX, clientY) => {
    if (viewMode === 'frontal') return;
    // Con la hoja de formaciones abierta, tocar el escenario mueve el centro de la formación
    if (presetSheet) {
      const c = stagePointFromClient(clientX, clientY, 0.5);
      if (c) setPresetSheet((ps) => (ps ? { ...ps, cx: c.gx, cy: c.gy } : ps));
      return;
    }
    if (!selected) return;
    const p = stagePointFromClient(clientX, clientY, gridSnap ? 0.5 : 0.1);
    if (!p) return;
    const { gx, gy } = p;
    // Imán: la marca nueva cae justo en el count más cercano
    if (magnet && selected.type !== 'stage' && !recording) {
      const tSnap = snapToBeat(currentTimeRef.current);
      currentTimeRef.current = tSnap;
      setCurrentTime(tSnap);
    }

    // Modo formación: mover a todo el grupo seleccionado junto, preservando distancias relativas
    if (formationMode && formationIds.length > 0 && selected.type === 'dancer' && formationIds.includes(selected.id)) {
      const refPos = interp('dancer', formationIds[0], currentTime) || { x: gx, y: gy };
      const dx = gx - refPos.x, dy = gy - refPos.y;
      pushHistory();
      formationIds.forEach((id) => {
        const pos = interp('dancer', id, currentTime) || { x: gx, y: gy };
        setKeyframe('dancer', id, pos.x + dx, pos.y + dy);
      });
      return;
    }

    if (selected.type === 'stage') {
      pushHistory();
      setStageElements((els) => els.map((e) => e.id === selected.id ? { ...e, x: gx, y: gy } : e));
      return;
    }
    if (selected.type === 'light') {
      const light = lights.find((l) => l.id === selected.id);
      if (light?.type === 'flash') {
        pushHistory();
        setKeyframe('light', selected.id, 0, 0, { intensity: 100 });
        return;
      }
    }
    pushHistory();
    setKeyframe(selected.type, selected.id, gx, gy);
    if (selected.type === 'dancer' && mirrorPair[selected.id]) {
      const axis = mirrorAxis[selected.id] || 'vertical';
      const m = mirrorPoint(gx, gy, axis, gridCols, gridRows);
      setKeyframe('dancer', mirrorPair[selected.id], m.x, m.y);
    }
  };

  // Paso 2: ubicar posición inicial de un bailarín (siempre en t=0, sin importar el timeline)
  const handleStep2Point = (clientX, clientY) => {
    if (!selected || selected.type !== 'dancer') return;
    const p = stagePointFromClient(clientX, clientY, 0.5);
    if (!p) return;
    pushHistory();
    const placeAt = (dancerId, x, y) => {
      setKeyframes((prev) => {
        const idx = prev.findIndex((k) => k.entityType === 'dancer' && k.entityId === dancerId && k.time === 0);
        if (idx >= 0) {
          const copy = [...prev];
          copy[idx] = { ...copy[idx], x, y };
          return copy;
        }
        return [...prev, { id: `kf${Date.now()}-${Math.random()}-${dancerId}`, entityType: 'dancer', entityId: dancerId, time: 0, x, y }];
      });
    };
    placeAt(selected.id, p.gx, p.gy);
    if (mirrorPair[selected.id]) {
      const axis = mirrorAxis[selected.id] || 'vertical';
      const m = mirrorPoint(p.gx, p.gy, axis, gridCols, gridRows);
      placeAt(mirrorPair[selected.id], m.x, m.y);
    }
  };

  // Muestra posición continua durante grabación (arrastre en vivo mientras corre el tiempo)
  const handleStageDrag = (clientX, clientY) => {
    if (!selected || selected.type === 'stage') return;
    if (selected.type === 'light') {
      const light = lights.find((l) => l.id === selected.id);
      if (light?.type === 'flash') return;
    }
    const now = performance.now();
    if (now - lastSampleRef.current < 90) return;
    lastSampleRef.current = now;
    const p = stagePointFromClient(clientX, clientY, 0.1);
    if (!p) return;
    const rec = recordSessionRef.current ? { _rec: true } : {};
    setKeyframe(selected.type, selected.id, p.gx, p.gy, rec);
    if (selected.type === 'dancer' && mirrorPair[selected.id]) {
      const axis = mirrorAxis[selected.id] || 'vertical';
      const m = mirrorPoint(p.gx, p.gy, axis, gridCols, gridRows);
      setKeyframe('dancer', mirrorPair[selected.id], m.x, m.y, rec);
    }
  };

  const handleDragLaserOrigin = (lightId, x, y) => {
    updateLight(lightId, { originX: x, originY: y });
  };

  const stopRecordingAndSimplify = () => {
    setRecording(false);
    setPlaying(false);
    const session = recordSessionRef.current;
    recordSessionRef.current = null;
    if (session) {
      const { type, id, startTime } = session;
      const endTime = currentTimeRef.current;
      setKeyframes((prev) => {
        // Sólo se toca el tramo grabado [inicio, fin]: las marcas posteriores quedan intactas.
        const inWin = (k) => k.entityType === type && k.entityId === id && k.time >= startTime - 0.001 && k.time <= endTime + 0.001;
        // Las marcas viejas dentro del tramo se reemplazan por lo grabado (salvo la del punto de arranque).
        let base = prev.filter((k) => !(inWin(k) && !k._rec && Math.abs(k.time - startTime) > 0.05));
        const segment = base.filter(inWin).sort((a, b) => a.time - b.time);
        let result;
        if (segment.length < 3) {
          result = base;
        } else {
          const simplified = simplifyPath(segment, 0.15);
          const keepIds = new Set(simplified.map((p) => p.id));
          result = base.filter((k) => !inWin(k) || keepIds.has(k.id));
        }
        // lo grabado queda como marcas de paso, salvo la última (donde termina = su lugar)
        const recLast = result.filter((k) => k._rec).reduce((m, k) => (m && m.time >= k.time ? m : k), null);
        result = result.map((k) => (k._rec ? (({ _rec, ...rest }) => (recLast && k.id === recLast.id ? rest : { ...rest, via: true }))(k) : k));
        // Ajustar a compás lo recién grabado: los pasos caen justo en el tiempo musical
        if (quantizeOnRecord && type === 'dancer') {
          const unit = (60 / bpm) / 2;
          let lastTime = -Infinity;
          const survivors = result
            .filter((k) => k.entityType === type && k.entityId === id && k.time >= startTime - 0.001 && k.time <= endTime + 0.001)
            .sort((a, b) => a.time - b.time);
          const quantized = new Map();
          for (const k of survivors) {
            let snapped = Math.round(k.time / unit) * unit;
            if (snapped <= lastTime) snapped = lastTime + 0.01;
            quantized.set(k.id, snapped);
            lastTime = snapped;
          }
          result = result.map((k) => quantized.has(k.id) ? { ...k, time: quantized.get(k.id) } : k);
        }
        return result;
      });
    }
  };

  const toggleRecording = () => {
    if (recording) {
      stopRecordingAndSimplify();
    } else {
      if (!selected || selected.type === 'stage') return;
      if (selected.type === 'light') {
        const light = lights.find((l) => l.id === selected.id);
        if (light?.type === 'flash') return;
      }
      pushHistory();
      hintOnce('grabar', '● GRABANDO: arrastrá al bailarín por el escenario mientras suena. Tocá GRABAR de nuevo para terminar.');
      recordSessionRef.current = { type: selected.type, id: selected.id, startTime: currentTime };
      if (audioRef.current && audioUrl) audioRef.current.play().catch(() => {}); // dentro del toque (iOS)
      setRecording(true);
      setPlaying(true);
    }
  };

  const addDancer = () => {
    if (tourIdxRef.current !== null) setTimeout(() => tourEvent('dancer'), 0);
    pushHistory();
    const id = Date.now();
    const idx = dancers.length;
    const d = {
      id, name: String.fromCharCode(65 + (idx % 26)),
      color: DANCER_COLORS[idx % DANCER_COLORS.length],
      role: 'secundario', defaultSpeed: 1.5,
    };
    setDancers([...dancers, d]);
    // Auto-place a starting position at t=0 so el bailarín es visible desde el inicio
    const startX = 2 + (idx % 6) * 2;
    const startY = gridRows - 1.5;
    setKeyframes((prev) => [...prev, { id: `kf${Date.now()}`, entityType: 'dancer', entityId: id, time: 0, x: startX, y: startY }]);
    setSelected({ type: 'dancer', id });
  };
  const removeDancer = (id) => {
    pushHistory();
    setDancers(dancers.filter((d) => d.id !== id));
    setKeyframes(keyframes.filter((k) => !(k.entityType === 'dancer' && k.entityId === id)));
    if (selected?.type === 'dancer' && selected.id === id) setSelected(null);
    // Limpiar referencias huérfanas: formaciones y sincronización que apuntaban a este bailarín
    setFormationIds((ids) => ids.filter((fid) => fid !== id));
    setSyncTarget((s) => {
      const next = { ...s };
      delete next[id];
      for (const k of Object.keys(next)) if (next[k] === id) delete next[k];
      return next;
    });
    setMirrorPair((prev) => {
      const partner = prev[id];
      const next = { ...prev };
      delete next[id];
      if (partner) delete next[partner];
      return next;
    });
  };

  const addLight = (type) => {
    pushHistory();
    const id = Date.now();
    const idx = lights.length;
    let l;
    if (type === 'spot') l = { id, name: `Spot ${idx + 1}`, color: LIGHT_COLORS[idx % LIGHT_COLORS.length], type: 'spot', radius: 3, rigHeight: 6 };
    else if (type === 'flash') l = { id, name: `Flash ${idx + 1}`, color: FLASH_COLORS[idx % FLASH_COLORS.length], type: 'flash', flashDuration: 0.15 };
    else l = { id, name: `Laser ${idx + 1}`, color: LASER_COLORS[idx % LASER_COLORS.length], type: 'laser', originX: gridCols / 2, originY: 0, originZ: 4 };
    setLights([...lights, l]);
    setSelected({ type: 'light', id });
  };
  const removeLight = (id) => {
    pushHistory();
    setLights(lights.filter((l) => l.id !== id));
    setKeyframes(keyframes.filter((k) => !(k.entityType === 'light' && k.entityId === id)));
    if (selected?.type === 'light' && selected.id === id) setSelected(null);
  };

  const addStageElement = (type) => {
    pushHistory();
    setTimeout(() => tourEvent('platform'), 0);
    const id = `e${Date.now()}`;
    const el = type === 'ramp'
      ? { id, type: 'ramp', name: 'Rampa', x: 6, y: 3, w: 2, d: 2, z: 1, dir: 'S', rot: 0 }
      : type === 'stairs'
      ? { id, type: 'stairs', name: 'Escalera', x: 6, y: 3, w: 2, d: 2, z: 1, dir: 'S', steps: 6, rot: 0 }
      : { id, type: 'platform', name: 'Plataforma', x: 6, y: 3, w: 3, d: 2, z: 1, rot: 0 };
    setStageElements([...stageElements, el]);
    setSelected({ type: 'stage', id });
  };
  const removeStageElement = (id) => {
    pushHistory();
    setStageElements(stageElements.filter((e) => e.id !== id));
    if (selected?.type === 'stage' && selected.id === id) setSelected(null);
  };
  const updateStageElement = (id, patch) => setStageElements(stageElements.map((e) => e.id === id ? { ...e, ...patch } : e));
  const updateDancer = (id, patch) => setDancers(dancers.map((d) => d.id === id ? { ...d, ...patch } : d));
  const updateLight = (id, patch) => setLights(lights.map((l) => l.id === id ? { ...l, ...patch } : l));

  const getSegments = (dancerId) => {
    const kfs = keyframes
      .filter((k) => k.entityType === 'dancer' && k.entityId === dancerId)
      .sort((a, b) => a.time - b.time);
    const segs = [];
    for (let i = 0; i < kfs.length - 1; i++) {
      const a = kfs[i], b = kfs[i + 1];
      const isCurve = typeof b.curveX === 'number' && typeof b.curveY === 'number';
      const dist = isCurve ? arcLength(a, b) : Math.hypot(b.x - a.x, b.y - a.y);
      const dur = b.time - a.time;
      segs.push({
        fromId: a.id, toId: b.id, fromTime: a.time, toTime: b.time,
        duration: dur, distance: dist, speed: dur > 0 ? dist / dur : 0,
        ease: b.ease === 'smooth' ? 'smooth' : 'linear',
        curve: isCurve, curveX: b.curveX, curveY: b.curveY,
        note: b.note || '',
        heightJump: findHeightJump(stageElements, a.x, a.y, b.x, b.y, 14, b.curveX, b.curveY),
      });
    }
    return segs;
  };

  const setSegmentDuration = (dancerId, toId, newDur) => {
    pushHistory();
    const kfs = keyframes.filter((k) => k.entityType === 'dancer' && k.entityId === dancerId).sort((a, b) => a.time - b.time);
    const toIdx = kfs.findIndex((k) => k.id === toId);
    if (toIdx <= 0) return;
    const currentDur = kfs[toIdx].time - kfs[toIdx - 1].time;
    const nd = Math.max(0.1, newDur);
    const delta = nd - currentDur;
    const shiftIds = new Set(kfs.slice(toIdx).map((k) => k.id));
    setKeyframes((prev) => prev.map((k) => shiftIds.has(k.id) ? { ...k, time: k.time + delta } : k));
  };

  const applyDefaultSpeed = (dancerId) => {
    const d = dancers.find((x) => x.id === dancerId);
    if (!d) return;
    const kfs = keyframes.filter((k) => k.entityType === 'dancer' && k.entityId === dancerId).sort((a, b) => a.time - b.time);
    if (kfs.length < 2) return;
    const confirmed = window.confirm(
      `Esto va a recalcular TODOS los tiempos de "${d.name}" según una velocidad fija de ${d.defaultSpeed.toFixed(1)} m/s.\n\n` +
      `Si grabaste este recorrido a mano (arrastrando), esta acción reemplaza ese timing real por uno uniforme calculado solo por distancia.\n\n` +
      `¿Continuar? (podés deshacerlo con Ctrl+Z)`
    );
    if (!confirmed) return;
    pushHistory();
    let t = kfs[0].time;
    const updates = new Map();
    for (let i = 1; i < kfs.length; i++) {
      const dist = Math.hypot(kfs[i].x - kfs[i - 1].x, kfs[i].y - kfs[i - 1].y);
      const segDur = d.defaultSpeed > 0 ? dist / d.defaultSpeed : 1;
      t += Math.max(0.1, segDur);
      updates.set(kfs[i].id, t);
    }
    setKeyframes((prev) => prev.map((k) => updates.has(k.id) ? { ...k, time: updates.get(k.id) } : k));
  };

  // ---- Sincronización entre bailarines ----

  // Ajusta las marcas de un bailarín para que caigan justo en la grilla musical (compás/mitad
  // de compás), en vez de en tiempos "sueltos". Evita colisiones nudgeando 10ms si dos caen igual.
  const snapDancerToBeat = (dancerId, subdivision = 2) => {
    const kfs = keyframes.filter((k) => k.entityType === 'dancer' && k.entityId === dancerId).sort((a, b) => a.time - b.time);
    if (kfs.length === 0) return;
    pushHistory();
    const unit = (60 / bpm) / subdivision;
    let lastTime = -Infinity;
    const updates = new Map();
    for (const k of kfs) {
      let snapped = Math.round(k.time / unit) * unit;
      if (snapped <= lastTime) snapped = lastTime + 0.01;
      updates.set(k.id, snapped);
      lastTime = snapped;
    }
    setKeyframes((prev) => prev.map((k) => updates.has(k.id) ? { ...k, time: updates.get(k.id) } : k));
  };

  // Corre TODO el recorrido de un bailarín en el tiempo para que su marca más cercana al
  // playhead coincida exactamente con la del bailarín de referencia — así entran juntos a un cue.
  const alignDancerToReference = (dancerId, referenceId) => {
    const mine = keyframes.filter((k) => k.entityType === 'dancer' && k.entityId === dancerId);
    const ref = keyframes.filter((k) => k.entityType === 'dancer' && k.entityId === referenceId);
    if (mine.length === 0 || ref.length === 0) return;
    const nearest = (arr) => arr.reduce((best, k) => Math.abs(k.time - currentTime) < Math.abs(best.time - currentTime) ? k : best, arr[0]);
    const myNearest = nearest(mine);
    const refNearest = nearest(ref);
    const delta = refNearest.time - myNearest.time;
    if (Math.abs(delta) < 0.001) return;
    pushHistory();
    setKeyframes((prev) => prev.map((k) => (k.entityType === 'dancer' && k.entityId === dancerId) ? { ...k, time: Math.max(0, k.time + delta) } : k));
  };

  const matchSpeedToReference = (dancerId, referenceId) => {
    const ref = dancers.find((d) => d.id === referenceId);
    if (!ref) return;
    pushHistory();
    updateDancer(dancerId, { defaultSpeed: ref.defaultSpeed });
  };

  // Emparejar espejo — bidireccional: si A espeja con B, mover a cualquiera de los dos
  // mueve al otro reflejado. Elegir "— ninguno —" (id null) desactiva la pareja de ambos lados.
  const setMirrorPartner = (dancerId, partnerId) => {
    pushHistory();
    setMirrorPair((prev) => {
      const next = { ...prev };
      const oldPartner = next[dancerId];
      if (oldPartner) delete next[oldPartner];
      delete next[dancerId];
      if (partnerId) {
        next[dancerId] = partnerId;
        next[partnerId] = dancerId;
      }
      return next;
    });
  };
  const setMirrorAxisFor = (dancerId, axis) => {
    pushHistory();
    setMirrorAxisMap((prev) => {
      const partner = mirrorPair[dancerId];
      const next = { ...prev, [dancerId]: axis };
      if (partner) next[partner] = axis;
      return next;
    });
  };

  // Espeja retroactivamente TODO el camino ya dibujado de un bailarín sobre su pareja —
  // no solo lo que se mueva de acá en adelante.
  const mirrorEntirePath = (dancerId) => {
    const partnerId = mirrorPair[dancerId];
    if (!partnerId) return;
    const axis = mirrorAxis[dancerId] || 'vertical';
    const myKfs = keyframes.filter((k) => k.entityType === 'dancer' && k.entityId === dancerId);
    if (myKfs.length === 0) return;
    if (!window.confirm(`Esto va a reemplazar TODO el camino de ${dancers.find((d) => d.id === partnerId)?.name} por el espejo del de ${dancers.find((d) => d.id === dancerId)?.name}. ¿Continuar?`)) return;
    pushHistory();
    setKeyframes((prev) => {
      const withoutPartner = prev.filter((k) => !(k.entityType === 'dancer' && k.entityId === partnerId));
      const mirrored = myKfs.map((k) => {
        const m = mirrorPoint(k.x, k.y, axis, gridCols, gridRows);
        return { ...k, id: `${k.id}-mir-${Date.now()}`, entityId: partnerId, x: m.x, y: m.y };
      });
      return [...withoutPartner, ...mirrored];
    });
  };

  const toggleSegmentEase = (dancerId, toId) => {
    pushHistory();
    setKeyframes((prev) => prev.map((k) => k.id === toId ? { ...k, ease: k.ease === 'smooth' ? 'linear' : 'smooth' } : k));
  };

  // Convierte un tramo recto en curva (arco Bézier) o lo vuelve a dejar recto.
  const toggleSegmentCurve = (dancerId, toId) => {
    pushHistory();
    setKeyframes((prev) => {
      const sorted = prev.filter((k) => k.entityType === 'dancer' && k.entityId === dancerId).sort((a, b) => a.time - b.time);
      const idx = sorted.findIndex((k) => k.id === toId);
      const target = sorted[idx];
      const from = sorted[idx - 1];
      if (!target || !from) return prev;
      const hasCurve = typeof target.curveX === 'number';
      if (hasCurve) {
        return prev.map((k) => k.id === toId ? { ...k, curveX: undefined, curveY: undefined } : k);
      }
      const c = defaultCurveControl(from.x, from.y, target.x, target.y);
      return prev.map((k) => k.id === toId ? { ...k, curveX: c.x, curveY: c.y } : k);
    });
  };
  // Arrastrar el punto de control de la curva directo en el escenario
  const setSegmentCurvePoint = (toId, x, y) => {
    setKeyframes((prev) => prev.map((k) => k.id === toId ? { ...k, curveX: x, curveY: y } : k));
  };

  // Nota del coreógrafo para el bailarín en este tramo — no pushHistory por cada letra tipeada,
  // solo al llegar/salir del campo (evitaría inundar el undo); se guarda directo por simplicidad.
  const setSegmentNote = (toId, note) => {
    setKeyframes((prev) => prev.map((k) => k.id === toId ? { ...k, note } : k));
  };

  const flashOverlay = useMemo(() => {
    const active = [];
    for (const l of lights) {
      if (l.type !== 'flash') continue;
      const dur = l.flashDuration || 0.15;
      const kfs = keyframes.filter((k) => k.entityType === 'light' && k.entityId === l.id);
      for (const k of kfs) {
        if (currentTime >= k.time && currentTime <= k.time + dur) {
          const t = (currentTime - k.time) / dur;
          const decay = 1 - t;
          const i = decay * (k.intensity ?? 100) / 100;
          if (i > 0) active.push({ color: l.color, intensity: i });
        }
      }
    }
    return active;
  }, [lights, keyframes, currentTime]);

  const AUDIO_EMBED_LIMIT = 15_000_000; // ~15MB: el guardado va a IndexedDB (cientos de MB en tablet), una canción completa entra sin problema

  const onAudioUpload = (e) => {
    const file = e.target.files?.[0];
    try { e.target.value = ''; } catch (err) { /* nada */ }
    if (!file) return;
    audioFailedRef.current = false;
    setPlaying(false);
    setCurrentTime(0);
    showToast(`🎵 Cargando “${file.name}”…`, 'info', null, null, 2500);
    const url = URL.createObjectURL(file);
    setAudioUrl(url);
    setSongName(file.name.replace(/\.[^.]+$/, ''));
    const a = new Audio(url);
    a.addEventListener('loadedmetadata', () => {
      if (isFinite(a.duration) && a.duration > 0) setDuration(a.duration);
    });

    // Persistencia: si el archivo entra en el límite, lo guardamos como data URL para que
    // sobreviva a "Guardar para el equipo" / exportar / recargar la página. Si es muy grande,
    // avisamos — sigue sonando en ESTA sesión, pero no viaja con el proyecto guardado.
    try {
      if (typeof FileReader === 'undefined') throw new Error('FileReader no disponible');
      if (file.size <= AUDIO_EMBED_LIMIT) {
        const reader = new FileReader();
        reader.onload = () => {
          setAudioDataUrl(reader.result);
          setAudioStatus({ type: 'ok', msg: '🎵 Audio guardado con el proyecto — sobrevive a recargar y a "Guardar para el equipo".' });
          setTimeout(() => setAudioStatus(null), 4000);
        };
        reader.readAsDataURL(file);
      } else {
        setAudioDataUrl(null);
        setAudioStatus({ type: 'warn', msg: `⚠ El archivo pesa ${(file.size / 1_000_000).toFixed(1)}MB — muy grande para guardarlo con el proyecto. Suena en esta sesión, pero al recargar o compartir con el equipo hay que volver a cargarlo.` });
      }
    } catch (e) {
      setAudioDataUrl(null);
      setAudioStatus({ type: 'warn', msg: '⚠ No se pudo guardar el audio con el proyecto en este navegador. Sigue sonando en esta sesión.' });
    }

    // Detección automática de tempo — le da un punto de partida real al coreógrafo en vez
    // de que tenga que adivinar el BPM a mano.
    setDetectingBpm(true);
    detectBPM(file).then((detected) => {
      setDetectingBpm(false);
      if (detected) {
        setBpm(detected);
        setShowCounts(true);
        setAudioStatus({ type: 'ok', msg: `🎵 Tempo detectado automáticamente: ${detected} BPM. Ajustalo a mano si no coincide.` });
        setTimeout(() => setAudioStatus(null), 5000);
      }
    }).catch(() => setDetectingBpm(false));
  };

  const renderedDancers = dancers.map((d) => {
    const pos = interp('dancer', d.id, currentTime);
    const z = pos ? getGroundZ(stageElements, pos.x, pos.y) : 0;
    return { ...d, pos, z };
  });

  const renderedDancersAtZero = dancers.map((d) => {
    const pos = interp('dancer', d.id, 0);
    const z = pos ? getGroundZ(stageElements, pos.x, pos.y) : 0;
    return { ...d, pos, z };
  });

  const renderedLights = lights.map((l) => {
    const kf = l.type === 'flash' ? null : interp('light', l.id, currentTime);
    return { ...l, pos: kf, intensity: kf?.intensity ?? 0 };
  });

  const trail = useMemo(() => {
    if (!selected || !showTrails || selected.type === 'stage') return null;
    return keyframes
      .filter((k) => k.entityType === selected.type && k.entityId === selected.id)
      .sort((a, b) => a.time - b.time);
  }, [keyframes, selected, showTrails]);

  const allDancerTrails = useMemo(() => {
    if (!showAllTrails) return [];
    return dancers.map((d) => ({
      color: d.color,
      id: d.id,
      points: keyframes
        .filter((k) => k.entityType === 'dancer' && k.entityId === d.id)
        .sort((a, b) => a.time - b.time),
    })).filter((t) => t.points.length > 1);
  }, [dancers, keyframes, showAllTrails]);

  const entityColor = (type, id) => {
    if (type === 'dancer') return dancers.find((d) => d.id === id)?.color;
    if (type === 'light') return lights.find((l) => l.id === id)?.color;
    return '#8a83a0';
  };

  const selectedDancer = selected?.type === 'dancer' ? dancers.find((d) => d.id === selected.id) : null;
  const selectedSegments = selectedDancer ? getSegments(selectedDancer.id) : [];
  const pad = 0.7;

  // ---- Diseño 2026: datos derivados (formaciones, cruces, balance, fantasmas, mirada) ----
  const beatSec = 60 / (bpm || 120);
  const snapToBeat = (t) => Math.max(0, Math.min(duration, Math.round(t / beatSec) * beatSec));
  const tracks = useMemo(() => dancerTracks(dancers, keyframes), [dancers, keyframes]);
  const formations = useMemo(() => deriveFormations(dancers, keyframes, bpm), [dancers, keyframes, bpm]);
  // Los cálculos pesados (cruces, balance) esperan a que dejes de mover: así el arrastre no se traba en la tablet
  const [kfDeferred, setKfDeferred] = useState(keyframes);
  useEffect(() => { const id = setTimeout(() => setKfDeferred(keyframes), 350); return () => clearTimeout(id); }, [keyframes]);
  const crossings = useMemo(() => (step === 3 && dancers.length > 1 ? detectCrossings(dancers, kfDeferred, duration) : []), [dancers, kfDeferred, duration, step]);
  const balance = useMemo(() => (showBalance ? castBalance(dancers, kfDeferred, duration, gridCols, gridRows) : null), [showBalance, dancers, kfDeferred, duration, gridCols, gridRows]);
  const facings = {};
  dancers.forEach((d) => { const f = facingAt(tracks[d.id], currentTime); if (f !== null) facings[d.id] = f; });
  const nextGhosts = (step === 3 && showNextGhost && !playing && !recording && viewMode === 'cenital' && !presetSheet) ? dancers.map((d) => {
    const nk = (tracks[d.id] || []).find((k) => k.time > currentTime + 0.05);
    const cur = renderedDancers.find((r) => r.id === d.id)?.pos;
    if (!nk || !cur || Math.hypot(nk.x - cur.x, nk.y - cur.y) < 0.3) return null;
    return { id: d.id, color: d.color, role: d.role, name: d.name, x: nk.x, y: nk.y, fromX: cur.x, fromY: cur.y, curveX: nk.curveX, curveY: nk.curveY, inCounts: Math.round((nk.time - currentTime) / beatSec) };
  }).filter(Boolean) : [];
  const crossNow = crossings.filter((c) => Math.abs(c.time - currentTime) < 0.6);
  const presetTargets = (presetSheet && step === 3) ? assignPresetPositions(
    presetSheet.kind,
    renderedDancers.map((d) => ({ id: d.id, role: d.role, x: d.pos?.x, y: d.pos?.y })),
    { cx: presetSheet.cx ?? gridCols / 2, cy: presetSheet.cy ?? gridRows / 2, spread: presetSheet.spread, rotationDeg: presetSheet.rot, openDeg: presetSheet.open },
    gridCols, gridRows, { mode: presetSheet.mode || 'auto', pin: presetSheet.pin !== false, manual: presetSheet.manual || {} }) : null;
  const previewSlots = presetTargets ? renderedDancers.map((d) => presetTargets[d.id] ? { id: d.id, slot: presetTargets[d.id].i, color: d.color, role: d.role, name: d.name, x: presetTargets[d.id].x, y: presetTargets[d.id].y, fromX: d.pos?.x, fromY: d.pos?.y } : null).filter(Boolean) : [];
  // Cuánto camina cada uno para llegar a la figura (para comparar automático y manual)
  const presetStats = previewSlots.length ? (() => {
    const ds = previewSlots.map((g) => ({ name: g.name, d: typeof g.fromX === 'number' ? Math.hypot(g.x - g.fromX, g.y - g.fromY) : 0 }));
    const far = ds.reduce((m, x) => (x.d > m.d ? x : m), ds[0]);
    return { total: ds.reduce((a, x) => a + x.d, 0), far };
  })() : null;
  // Manual: lugar → bailarín. Si ese bailarín ya tenía otro lugar, intercambian.
  const presetMapping = () => { const m = {}; if (presetTargets) Object.entries(presetTargets).forEach(([id, sl]) => { m[sl.i] = Number(id); }); return m; };
  const setPresetMode = (mode) => setPresetSheet((ps) => (ps ? { ...ps, mode, manual: mode === 'manual' ? presetMapping() : ps.manual, sel: null } : ps));
  const presetAssign = (slotIdx, dancerId) => {
    const cur = presetMapping();
    const fromSlot = Object.keys(cur).map(Number).find((k) => cur[k] === dancerId);
    const prevOwner = cur[slotIdx];
    cur[slotIdx] = dancerId;
    if (fromSlot !== undefined && fromSlot !== slotIdx) { if (prevOwner !== undefined) cur[fromSlot] = prevOwner; else delete cur[fromSlot]; }
    setPresetSheet((ps) => (ps ? { ...ps, mode: 'manual', manual: cur, sel: null, selDancer: null } : ps));
  };
  // Tocar lugar y después bailarín, o bailarín y después lugar: las dos formas funcionan
  const onPresetSlot = (slotIdx) => {
    if (!presetSheet) return;
    if (presetSheet.selDancer != null) { presetAssign(slotIdx, presetSheet.selDancer); return; }
    setPresetSheet((ps) => (ps ? { ...ps, mode: 'manual', manual: ps.mode === 'manual' ? ps.manual : presetMapping(), sel: ps.sel === slotIdx ? null : slotIdx, selDancer: null } : ps));
  };
  const onPresetDancer = (id) => {
    if (!presetSheet) return;
    if (presetSheet.sel != null) { presetAssign(presetSheet.sel, id); return; }
    setPresetSheet((ps) => (ps ? { ...ps, selDancer: ps.selDancer === id ? null : id, sel: null } : ps));
    showToast(`Ahora tocá el lugar de la figura donde va ${dancers.find((d) => d.id === id)?.name || ''}`, 'info', null, null, 2400);
  };
  const openPresets = () => { tourEvent('preset-open'); hintOnce('formas', '✦ FORMAS: elegí la figura y tocá el escenario para centrarla. En AUTOMÁTICO la app elige quién va a cada lugar; en MANUAL lo elegís vos.'); setPresetSheet((p) => p || { kind: 'v', spread: 1.2, rot: 0, open: 70, cx: gridCols / 2, cy: gridRows / 2, mode: 'auto', pin: true, manual: {}, sel: null }); setOpenDrawer(null); setShowBalance(false); };
  const applyPreset = () => {
    if (!presetTargets) return;
    pushHistory();
    Object.entries(presetTargets).forEach(([id, p]) => setKeyframe('dancer', Number(id), p.x, p.y));
    setPresetSheet(null);
    tourEvent('preset');
  };
  const setFacingNow = (dancerId, deg) => {
    const pos = interp('dancer', dancerId, currentTime);
    if (!pos) return;
    pushHistory();
    setKeyframe('dancer', dancerId, pos.x, pos.y, { facing: deg === null ? undefined : deg });
  };
  // =====================================================================================
  // MOVIMIENTO FLUIDO: arrastre directo, lazo, trazo, formaciones, transiciones y precisión
  // =====================================================================================
  const clampX = (v) => Math.max(0, Math.min(gridCols, v));
  const clampY = (v) => Math.max(0, Math.min(gridRows, v));
  const snapStepM = gridSnap ? 0.5 : 0.1;
  const snapM = (v) => Math.round(v / snapStepM) * snapStepM;
  const groupActive = formationMode && formationIds.some((id) => dancers.some((d) => d.id === id));
  const dancerLabel = (id) => dancers.find((d) => d.id === id)?.name || '?';
  const posAt = (id, t) => { const p = interpSorted(tracks[id], t); return p ? { x: p.x, y: p.y } : null; };

  // Escribe posiciones de bailarines. Paso 2: en t=0. Paso 3: en el momento actual. Respeta las parejas espejo.
  const writeDancerPositions = (updates, timeOverride) => {
    const t = typeof timeOverride === 'number' ? timeOverride : (step === 2 ? 0 : currentTimeRef.current);
    const r2 = (v) => Math.round(v * 100) / 100;
    const all = updates.map((u) => ({ id: u.id, x: r2(clampX(u.x)), y: r2(clampY(u.y)) }));
    updates.forEach((u) => {
      const partner = mirrorPair[u.id];
      if (partner && !updates.some((v) => v.id === partner)) {
        const m = mirrorPoint(u.x, u.y, mirrorAxis[u.id] || 'vertical', gridCols, gridRows);
        all.push({ id: partner, x: r2(clampX(m.x)), y: r2(clampY(m.y)) });
      }
    });
    setKeyframes((prev) => {
      let next = prev;
      all.forEach(({ id, x, y }) => {
        const idx = next.findIndex((k) => k.entityType === 'dancer' && k.entityId === id && Math.abs(k.time - t) < 0.04);
        if (idx >= 0) { next = next.slice(); next[idx] = { ...next[idx], x, y }; }
        else next = [...next, { id: `kf${Date.now()}-${Math.random()}-${id}`, entityType: 'dancer', entityId: id, time: t, x, y }];
      });
      return next;
    });
  };

  // --- Arrastre directo de un bailarín (o del grupo elegido) ---
  const dragRef = useRef(null);
  const dragRafRef = useRef(0);
  const stopForEdit = () => {
    if (!playing) return;
    setPlaying(false);
    if (audioRef.current) { try { audioRef.current.pause(); } catch (e) { /* nada */ } }
  };
  const onDancerTap = (id) => {
    stopForEdit(); // editar con la música corriendo dejaría marcas en momentos distintos
    if (tool === 'lazo') {
      const has = formationIds.includes(id);
      const ids = has ? formationIds.filter((x) => x !== id) : [...formationIds, id];
      setFormationIds(ids); setFormationMode(ids.length > 0);
      if (!has) setSelected({ type: 'dancer', id });
      return;
    }
    // Tocar a alguien fuera del grupo suelta el grupo
    if (groupActive && !formationIds.includes(id)) { setFormationIds([]); setFormationMode(false); }
    setSelected({ type: 'dancer', id });
  };
  const onDancerDragStart = (id, gx, gy) => {
    if (step === 3 && magnet) { const ts = snapToBeat(currentTimeRef.current); currentTimeRef.current = ts; setCurrentTime(ts); }
    const t = step === 2 ? 0 : currentTimeRef.current;
    const live = formationIds.filter((g) => dancers.some((d) => d.id === g));
    const ids = (groupActive && live.includes(id) && live.length > 1) ? live : [id];
    const origin = {};
    ids.forEach((i) => { origin[i] = posAt(i, t) || { x: gx, y: gy }; });
    dragRef.current = { id, ids, start: { gx, gy }, origin, moved: false, last: null };
  };
  const onDancerDragMove = (gx, gy) => {
    const d = dragRef.current;
    if (!d) return;
    if (!d.moved) { d.moved = true; pushHistory(); }
    d.last = { gx, gy };
    if (dragRafRef.current) return;
    dragRafRef.current = requestAnimationFrame(() => {
      dragRafRef.current = 0;
      const g = dragRef.current;
      if (!g || !g.last) return;
      const lead = g.origin[g.id];
      const nx = clampX(snapM(lead.x + g.last.gx - g.start.gx)), ny = clampY(snapM(lead.y + g.last.gy - g.start.gy));
      const dx = nx - lead.x, dy = ny - lead.y;
      writeDancerPositions(g.ids.map((i) => ({ id: i, x: g.origin[i].x + dx, y: g.origin[i].y + dy })));
    });
  };
  const onDancerDragEnd = () => {
    const d = dragRef.current;
    if (d && d.moved) tourEvent('drag');
    if (d && d.moved && d.last) {
      // aplicar la última posición sin esperar al próximo cuadro
      if (dragRafRef.current) { cancelAnimationFrame(dragRafRef.current); dragRafRef.current = 0; }
      const lead = d.origin[d.id];
      const nx = clampX(snapM(lead.x + d.last.gx - d.start.gx)), ny = clampY(snapM(lead.y + d.last.gy - d.start.gy));
      writeDancerPositions(d.ids.map((i) => ({ id: i, x: d.origin[i].x + nx - lead.x, y: d.origin[i].y + ny - lead.y })));
    }
    dragRef.current = null;
  };

  // --- Lazo: rodear con el dedo a varios bailarines para moverlos juntos ---
  const pointInPoly = (x, y, poly) => {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const xi = poly[i].gx, yi = poly[i].gy, xj = poly[j].gx, yj = poly[j].gy;
      if (((yi > y) !== (yj > y)) && (x < ((xj - xi) * (y - yi)) / (yj - yi || 1e-9) + xi)) inside = !inside;
    }
    return inside;
  };
  const onLasso = (pts) => {
    stopForEdit();
    if (!pts || pts.length < 3) {
      if (groupActive) { setFormationIds([]); setFormationMode(false); showToast('Grupo suelto', 'info', null, null, 1600); }
      return;
    }
    const t = step === 2 ? 0 : currentTimeRef.current;
    const ids = dancers.filter((d) => { const p = posAt(d.id, t); return p && pointInPoly(p.x, p.y, pts); }).map((d) => d.id);
    setFormationIds(ids); setFormationMode(ids.length > 0);
    if (ids.length) {
      setSelected({ type: 'dancer', id: ids[0] });
      setTool('mover');
      tourEvent('lasso');
      showToast(`${ids.length} ${ids.length === 1 ? 'bailarín elegido' : 'bailarines elegidos'}: arrastrá a cualquiera y se mueven juntos`, 'ok', null, null, 3200);
    } else showToast('El lazo no rodeó a nadie. Dibujá un círculo alrededor de los bailarines.', 'warn');
  };
  const selectAllDancers = () => {
    const ids = dancers.map((d) => d.id);
    setFormationIds(ids); setFormationMode(ids.length > 0);
    if (ids.length) setSelected({ type: 'dancer', id: ids[0] });
    showToast('Todo el elenco elegido: arrastrá a cualquiera y se mueven todos', 'ok', null, null, 2600);
  };
  const clearGroup = () => { setFormationIds([]); setFormationMode(false); };

  // --- Trazo: dibujar el recorrido con el dedo hasta su próxima marca ---
  const onPathDrawn = (id, rawPts) => {
    if (step !== 3) return;
    let t0 = currentTimeRef.current;
    if (magnet) t0 = snapToBeat(t0);
    const tr = tracks[id] || [];
    const nextK = tr.find((k) => k.time > t0 + 0.05);
    const t1 = nextK ? nextK.time : Math.min(duration, t0 + 8 * beatSec);
    if (t1 <= t0 + 0.05) { showToast('No queda tiempo después de este momento para el recorrido.', 'warn'); return; }
    const start = posAt(id, t0) || { x: rawPts[0].gx, y: rawPts[0].gy };
    const pts = [start, ...rawPts.slice(1).map((p) => ({ x: clampX(p.gx), y: clampY(p.gy) }))];
    let path = simplifyPath(pts, 0.18);
    if (path.length < 2) path = [start, pts[pts.length - 1]];
    const cum = [0];
    for (let i = 1; i < path.length; i++) cum.push(cum[i - 1] + Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y));
    const L = cum[cum.length - 1];
    if (L < 0.25) return;
    const end = path[path.length - 1];
    path[path.length - 1] = { x: clampX(snapM(end.x)), y: clampY(snapM(end.y)) };
    pushHistory();
    setKeyframes((prev) => {
      const mine = (k) => k.entityType === 'dancer' && k.entityId === id;
      const keepFacing = nextK && typeof nextK.facing === 'number' ? { facing: nextK.facing } : {};
      let base = prev.filter((k) => !(mine(k) && k.time > t0 + 0.02 && k.time <= t1 + 0.02));
      if (!base.some((k) => mine(k) && Math.abs(k.time - t0) < 0.04)) base = [...base, { id: `kf${Date.now()}-p0-${id}`, entityType: 'dancer', entityId: id, time: t0, x: start.x, y: start.y }];
      const added = path.slice(1).map((p, i) => {
        const last = i === path.length - 2;
        const time = last ? t1 : t0 + ((t1 - t0) * cum[i + 1]) / L;
        return { id: `kf${Date.now()}-p${i + 1}-${id}-${Math.random()}`, entityType: 'dancer', entityId: id, time, x: p.x, y: p.y, ...(last ? keepFacing : { via: true }) };
      });
      return [...base, ...added];
    });
    const counts = Math.round((t1 - t0) / beatSec);
    tourEvent('trazo');
    showToast(`〰 Recorrido de ${dancerLabel(id)}: ${counts} counts (${fmt(t0)} → ${fmt(t1)})`, 'ok', 'DESHACER', () => undoRef.current && undoRef.current(), 4000);
  };

  // --- Formaciones ---
  const activeFormation = formations.find((f) => Math.abs(f.time - currentTime) < 0.06) || null;
  const jumpTo = (t) => { setPlaying(false); if (audioRef.current) { try { audioRef.current.pause(); } catch (e) { /* nada */ } } currentTimeRef.current = t; setCurrentTime(t); };
  const addFormation = () => {
    if (step !== 3 || dancers.length === 0) return;
    const cur = currentTimeRef.current;
    let t;
    if (activeFormation) {
      // parado sobre una formación: la nueva va 8 counts después (o a mitad de camino si la siguiente está cerca)
      const base = activeFormation.time;
      const nextF = formations.find((f) => f.time > base + 0.05);
      t = base + 8 * beatSec;
      if (nextF && t >= nextF.time - beatSec * 0.5) {
        const gapBeats = Math.round((nextF.time - base) / beatSec);
        if (gapBeats < 2) { showToast('No hay lugar entre esta formación y la siguiente. Mové la siguiente más tarde o probá en otro momento.', 'warn', null, null, 4500); return; }
        t = base + Math.floor(gapBeats / 2) * beatSec;
      }
    } else {
      t = snapToBeat(cur); // entre formaciones: la nueva va en este count
    }
    if (t > duration + 1e-6) { showToast(`La pieza termina en ${fmt(duration)}. Alargá la duración o cargá la canción para sumar más formaciones.`, 'warn', null, null, 4500); return; }
    pushHistory();
    setKeyframes((prev) => {
      const tr = dancerTracks(dancers, prev);
      let next = prev.slice();
      dancers.forEach((d) => {
        const list = tr[d.id];
        const p = interpSorted(list, t);
        if (!p) return;
        // la marca siguiente pierde su "ventana" (canon/ola): el tramo cambió de largo
        const after = list.find((k) => k.time > t + 0.04);
        if (after && after.win) next = next.map((k) => (k.id === after.id ? (({ win, ...rest }) => rest)(k) : k));
        const exists = next.some((k) => k.entityType === 'dancer' && k.entityId === d.id && Math.abs(k.time - t) < 0.04);
        if (!exists) next.push({ id: `kf${Date.now()}-F-${d.id}-${Math.random()}`, entityType: 'dancer', entityId: d.id, time: t, x: p.x, y: p.y });
      });
      return next;
    });
    jumpTo(t);
    tourEvent('formation');
    showToast(`＋ Formación nueva en ${countLabel(t)}. Arrastrá a los que cambian de lugar.`, 'ok', 'DESHACER', () => undoRef.current && undoRef.current(), 4200);
  };
  const deleteFormation = (f) => {
    if (!f) return;
    if (f.time < 0.05) { showToast('La formación inicial no se borra: es la posición de arranque (paso 2).', 'warn'); return; }
    pushHistory();
    setKeyframes((prev) => {
      const kept = prev.filter((k) => !(k.entityType === 'dancer' && k.time >= f.time - 0.001 && k.time <= f.time + 0.3));
      // la marca siguiente de cada bailarín ahora sale de antes: su ventana (canon/ola) ya no corresponde
      const tr = dancerTracks(dancers, kept);
      const strip = new Set();
      Object.values(tr).forEach((list) => { const nk = list.find((k) => k.time > f.time + 0.3); if (nk && nk.win) strip.add(nk.id); });
      return strip.size ? kept.map((k) => (strip.has(k.id) ? (({ win, ...rest }) => rest)(k) : k)) : kept;
    });
    setTransSheet(null);
    showToast(`✕ Formación ${f.index} borrada`, 'ok', 'DESHACER', () => undoRef.current && undoRef.current(), 4000);
  };
  const shiftFormation = (f, deltaBeats) => {
    if (!f || f.time < 0.05) return;
    const i = formations.findIndex((x) => x.index === f.index);
    const prevT = i > 0 ? formations[i - 1].time : 0;
    const nextT = i < formations.length - 1 ? formations[i + 1].time : duration;
    const nt = f.time + deltaBeats * beatSec;
    if (nt <= prevT + beatSec * 0.5 || nt >= nextT - beatSec * 0.5 || nt > duration) { showToast('No se puede mover más: chocaría con la formación de al lado.', 'warn', null, null, 2400); return; }
    pushHistory();
    const delta = nt - f.time;
    setKeyframes((prev) => prev.map((k) => (k.entityType === 'dancer' && k.time >= f.time - 0.001 && k.time <= f.time + 0.3 ? { ...k, time: k.time + delta } : k)));
    jumpTo(nt);
  };

  // --- Transiciones: juntos / canon / ola, "llegan en N counts", suave, evitar choques ---
  const transitionInfo = (() => {
    if (!activeFormation) return null;
    const i = formations.findIndex((x) => x.index === activeFormation.index);
    if (i <= 0) return null;
    const prevF = formations[i - 1];
    const tA = prevF.time, tB = activeFormation.time;
    const totalBeats = Math.max(1, Math.round((tB - tA) / beatSec));
    const crossIn = crossings.filter((c) => c.time > tA - 0.01 && c.time < tB + 0.01);
    return { prevF, f: activeFormation, tA, tB, totalBeats, crossIn };
  })();
  const openTransition = () => {
    if (!transitionInfo) { showToast('Tocá un cuadro de formación (desde la 2ª) para ajustar cómo llegan a ella.', 'warn'); return; }
    const { tA, tB, totalBeats } = transitionInfo;
    // leer lo que ya tiene aplicado el primero que se mueve
    let counts = totalBeats, smooth = false, mode = 'juntos';
    const arrivals = dancers.map((d) => (tracks[d.id] || []).find((k) => Math.abs(k.time - tB) < 0.3)).filter(Boolean);
    if (arrivals.length) {
      smooth = arrivals.every((k) => k.ease === 'smooth');
      const w = arrivals.find((k) => Array.isArray(k.win));
      if (w) { counts = Math.max(1, Math.round(((w.win[1] - w.win[0]) * (tB - tA)) / beatSec)); const starts = new Set(arrivals.map((k) => (k.win ? k.win[0].toFixed(3) : '0'))); if (starts.size > 1) mode = 'canon'; }
    }
    setTransSheet({ mode, counts: Math.min(counts, totalBeats), stagger: 1, smooth });
    tourEvent('transition-open');
    setPresetSheet(null); setShowBalance(false); setOpenDrawer(null);
  };
  const buildTransition = (kfs, info, sheet) => {
    const { tA, tB, totalBeats } = info;
    const span = tB - tA;
    const tr = dancerTracks(dancers, kfs);
    const parts = [];
    dancers.forEach((d) => {
      const list = tr[d.id];
      const arr = list.find((k) => Math.abs(k.time - tB) < 0.3);
      const idx = arr ? list.indexOf(arr) : -1;
      const prevK = idx > 0 ? list[idx - 1] : null;
      if (!arr || !prevK || Math.abs(prevK.time - tA) > 0.3) return; // tiene marcas intermedias (trazo): se respeta
      const moving = Math.hypot(arr.x - prevK.x, arr.y - prevK.y) > 0.05;
      parts.push({ d, arr, prevK, moving });
    });
    const movers = parts.filter((p) => p.moving);
    if (sheet.mode === 'ola') movers.sort((a, b) => a.prevK.x - b.prevK.x);
    const n = movers.length;
    const moveDur = Math.min(span, Math.max(1, Math.min(sheet.counts, totalBeats)) * beatSec);
    let stag = sheet.mode === 'juntos' || n < 2 ? 0 : sheet.stagger * beatSec;
    if (n > 1 && moveDur + (n - 1) * stag > span) stag = Math.max(0, (span - moveDur) / (n - 1));
    const patch = new Map();
    movers.forEach((p, i) => {
      const startT = tB - moveDur - (n - 1 - i) * stag;
      const s0 = Math.max(0, (startT - tA) / span), s1 = Math.min(1, (startT + moveDur - tA) / span);
      const win = (s0 < 0.001 && s1 > 0.999) ? undefined : [Number(s0.toFixed(4)), Number(s1.toFixed(4))];
      patch.set(p.arr.id, { win, ease: sheet.smooth ? 'smooth' : undefined });
    });
    parts.filter((p) => !p.moving).forEach((p) => patch.set(p.arr.id, { win: undefined, ease: p.arr.ease }));
    const out = kfs.map((k) => {
      if (!patch.has(k.id)) return k;
      const { win, ease } = patch.get(k.id);
      const c = { ...k };
      if (win) c.win = win; else delete c.win;
      if (ease) c.ease = ease; else delete c.ease;
      return c;
    });
    return { kfs: out, skipped: parts.length < dancers.length ? dancers.length - parts.length : 0, movers: n };
  };
  const applyTransition = () => {
    if (!transitionInfo || !transSheet) return;
    pushHistory();
    const res = buildTransition(keyframes, transitionInfo, transSheet);
    setKeyframes(res.kfs);
    tourEvent('transition');
    const label = transSheet.mode === 'juntos' ? 'todos juntos' : transSheet.mode === 'canon' ? 'en canon' : 'en ola';
    showToast(`⇄ Transición a F${transitionInfo.f.index}: ${label}, llegan en ${Math.min(transSheet.counts, transitionInfo.totalBeats)} counts${res.skipped ? ` · ${res.skipped} con recorrido propio no se tocaron` : ''}`, 'ok', 'DESHACER', () => undoRef.current && undoRef.current(), 4200);
  };
  const avoidCollisions = () => {
    if (!transitionInfo) return;
    const { tA, tB } = transitionInfo;
    const countIn = (kf) => detectCrossings(dancers, kf, tB + 0.01, 0.6, 0.1, Math.max(0, tA - 0.01));
    const arrivalOf = (kf, who) => {
      const list = dancerTracks(dancers, kf)[who];
      const arr = list.find((k) => Math.abs(k.time - tB) < 0.3);
      const idx = arr ? list.indexOf(arr) : -1;
      const prevK = idx > 0 ? list[idx - 1] : null;
      return arr && prevK && Math.abs(prevK.time - tA) <= 0.3 ? { arr, prevK } : null;
    };
    let work = keyframes;
    let cs = countIn(work);
    const start = cs.length;
    const touched = new Set();
    // Búsqueda golosa: por cada choque, probar curvar a uno u otro hacia cada lado y quedarse con lo que más choques saca
    for (let iter = 0; iter < 8 && cs.length; iter++) {
      let best = null;
      for (const c of cs.slice(0, 3)) {
        for (const who of [c.a, c.b]) {
          const seg = arrivalOf(work, who);
          if (!seg) continue;
          const { arr, prevK } = seg;
          const vx = arr.x - prevK.x, vy = arr.y - prevK.y, len = Math.hypot(vx, vy);
          if (len < 0.3) continue;
          const nx = -vy / len, ny = vx / len, mx = (arr.x + prevK.x) / 2, my = (arr.y + prevK.y) / 2;
          for (const side of [1, -1]) for (const off of [1.4, 2.4, 3.4]) {
            const cand = work.map((k) => (k.id === arr.id ? { ...k, curveX: clampX(mx + nx * side * off), curveY: clampY(my + ny * side * off) } : k));
            const n = countIn(cand).length;
            if (!best || n < best.n) best = { n, cand, id: arr.id };
          }
        }
      }
      if (!best || best.n >= cs.length) break;
      work = best.cand; touched.add(best.id); cs = countIn(work);
    }
    if (!touched.size) { showToast('No encontré cómo desviarlos: probá CANON u OLA para que no salgan a la vez.', 'warn', null, null, 4000); return; }
    pushHistory();
    setKeyframes(work);
    const left = cs.length;
    showToast(left ? `↝ Desvié ${touched.size} ${touched.size === 1 ? 'recorrido' : 'recorridos'}: de ${start} choques quedan ${left}. Probá también CANON u OLA.` : `↝ Listo: desvié ${touched.size} ${touched.size === 1 ? 'recorrido' : 'recorridos'} y no quedan choques`, left ? 'warn' : 'ok', 'DESHACER', () => undoRef.current && undoRef.current(), 4500);
  };
  const playFrom = (t) => {
    const a = audioRef.current;
    currentTimeRef.current = t; setCurrentTime(t);
    if (a && audioUrl) { try { a.currentTime = t; } catch (e) { /* nada */ } a.play().catch(() => {}); }
    setPlaying(true);
  };

  // --- Precisión: flechitas, alinear, repartir, espejar ---
  const targetIds = () => {
    if (groupActive) return formationIds.filter((g) => dancers.some((d) => d.id === g));
    if (selected?.type === 'dancer') return [selected.id];
    return [];
  };
  const nudge = (dx, dy) => {
    const ids = targetIds();
    if (!ids.length) { showToast('Elegí un bailarín primero', 'warn'); return; }
    const t = step === 2 ? 0 : currentTimeRef.current;
    pushHistory();
    writeDancerPositions(ids.map((id) => { const p = posAt(id, t) || { x: 0, y: 0 }; return { id, x: Math.round((p.x + dx) * 100) / 100, y: Math.round((p.y + dy) * 100) / 100 }; }));
  };
  const arrangeGroup = (kind) => {
    const ids = targetIds();
    const t = step === 2 ? 0 : currentTimeRef.current;
    if (kind !== 'espejar' && ids.length < 2) { showToast('Elegí dos o más con ⬚ LAZO (o TODOS) para alinear o repartir', 'warn', null, null, 3500); return; }
    if (!ids.length) { showToast('Elegí un bailarín primero', 'warn'); return; }
    const ps = ids.map((id) => ({ id, ...(posAt(id, t) || { x: 0, y: 0 }) }));
    let ups;
    if (kind === 'alinH') { const y = snapM(ps.reduce((s, p) => s + p.y, 0) / ps.length); ups = ps.map((p) => ({ id: p.id, x: p.x, y })); }
    else if (kind === 'alinV') { const x = snapM(ps.reduce((s, p) => s + p.x, 0) / ps.length); ups = ps.map((p) => ({ id: p.id, x, y: p.y })); }
    else if (kind === 'repH' || kind === 'repV') {
      const key = kind === 'repH' ? 'x' : 'y';
      const sorted = ps.slice().sort((a, b) => a[key] - b[key]);
      const lo = sorted[0][key], hi = sorted[sorted.length - 1][key];
      const span = hi - lo < 0.5 ? (sorted.length - 1) * 1.2 : hi - lo;
      const start = hi - lo < 0.5 ? lo - span / 2 : lo;
      ups = sorted.map((p, i) => ({ id: p.id, x: p.x, y: p.y, [key]: Math.round((start + (span * i) / (sorted.length - 1)) * 100) / 100 }));
    } else { ups = ps.map((p) => ({ id: p.id, x: gridCols - p.x, y: p.y })); }
    pushHistory();
    writeDancerPositions(ups);
    tourEvent('arrange');
    const names = { alinH: 'Alineados en fila', alinV: 'Alineados en columna', repH: 'Repartidos a lo ancho', repV: 'Repartidos a lo hondo', espejar: 'Espejados (izquierda ↔ derecha)' };
    showToast(`${names[kind]} en ${step === 2 ? 'el arranque' : fmt(t)}`, 'ok', 'DESHACER', () => undoRef.current && undoRef.current(), 3000);
  };
  // ===================== Tutorial: recorrido inicial + guías por tema =====================
  const MAS = (lbl) => `.stage-more .rail-btn[aria-label='${lbl}']`;
  const RAIL = (lbl) => `.stage-rail .rail-btn[aria-label='${lbl}']`;
  const toFormation = (n) => () => { const f = formations[n]; if (f) jumpTo(f.time); };
  const openIns = (extra) => () => { setInspectorOpen(true); if (extra) extra(); };
  const ensureSel = () => { if (selected?.type !== 'dancer' && dancers[0]) setSelected({ type: 'dancer', id: dancers[0].id }); };
  const GUIDES = [
    { id: 'inicio', icon: '▶', name: 'Recorrido inicial', desc: 'Lo básico para armar tu primera coreo (2 min)', steps: [
      { app: 1, target: '.stepper', title: 'Tres pasos', text: 'La coreo se arma en 3 pasos: escenario, bailarines y movimientos. Arriba siempre ves en cuál estás.' },
      { app: 1, drawer: 'left', target: '.stage-size', title: 'Medidas del escenario', text: 'Poné el ancho y el fondo reales, en metros. Cada cuadro de la grilla es 1 metro.' },
      { app: 2, drawer: 'left', target: '.add-dancer', title: 'Sumá a tu elenco', text: 'Tocá + BAILARÍN por cada persona. Después le podés cambiar el nombre y el color.', wait: 'dancer' },
      { app: 2, target: '.coreus-stage', title: 'Dónde arrancan', text: 'Arrastrá a un bailarín con el dedo hasta su lugar de arranque.', wait: 'drag' },
      { app: 3, target: '.stage-song', title: 'La canción', text: 'Acá subís la canción (MP3 o M4A). La app detecta el tempo y arma los counts sola.' },
      { app: 3, target: '.count-bar', title: 'Los counts', text: 'Cada casillero es un tiempo, en frases de 8. Tocá uno para ir a ese momento.', wait: 'count' },
      { app: 3, target: '.stage-formations', title: 'Formaciones', text: 'Cada cuadro es una formación. La coreo es una secuencia de cuadros y la app arma los traslados entre uno y otro.' },
      { app: 3, target: '.stage-formations .add-formation', title: 'Nueva formación', text: 'Tocá ＋ FORMACIÓN: copia la formación actual 8 counts después.', wait: 'formation' },
      { app: 3, target: '.coreus-stage', title: 'Mové a quien cambia', text: 'Arrastrá a los que cambian de lugar en esta formación. Los demás se quedan donde estaban.', wait: 'drag' },
      { app: 3, target: '.stage-play', title: 'Miralo', text: 'Dale play: vas a ver cómo pasan de una formación a la otra.', wait: 'play' },
      { app: 3, target: RAIL('DESHACER'), title: 'Sin miedo', text: 'Si algo sale mal, DESHACER. Todo se guarda solo, no hace falta apretar nada.' },
      { app: 3, target: RAIL('MÁS'), title: 'Hay más', text: 'En MÁS → 🎓 TUTORIAL tenés guías cortas de cada herramienta: lazo, trazo, transiciones, luces y más.' },
    ] },
    { id: 'escenario', icon: '▭', name: 'El escenario', desc: 'Medidas, tarimas, rampas, pantallas y vistas', steps: [
      { app: 1, drawer: 'left', target: '.stage-size', title: 'Medidas', text: 'Ancho (de lado a lado) y fondo (del público a la pared del fondo), en metros reales.' },
      { app: 1, drawer: 'left', target: '.add-platform', title: 'Tarimas, rampas y escaleras', text: 'Sumá lo que haya sobre el escenario. Probá con + PLATAFORMA.', wait: 'platform' },
      { app: 1, target: '.coreus-stage', title: 'Moverlas y medirlas', text: 'Arrastrá la tarima para moverla y tirá de las manijas de los bordes para cambiar el tamaño. La altura se pone en su ficha del panel.' },
      { app: 1, drawer: 'left', target: '.add-screen', title: 'Pantallas', text: 'Si hay pantalla o telón de fondo, sumala acá y elegí de qué lado está.' },
      { app: 1, target: '.view-toggle', title: 'Vistas', text: 'DESDE EL PÚBLICO muestra cómo se ve desde la platea y VISTA LIBRE lo gira en 3D.' },
    ] },
    { id: 'elenco', icon: '◆', name: 'El elenco', desc: 'Bailarines, nombre, color, principal y arranque', steps: [
      { app: 2, drawer: 'left', target: '.add-dancer', title: 'Sumar bailarines', text: 'Uno por persona.', wait: 'dancer' },
      { app: 2, drawer: 'left', target: '.dancer-row', title: 'Su ficha', text: 'Tocá el nombre para cambiarlo, elegí el color y marcá con ★ quién es principal (se dibuja con un rombo).' },
      { app: 2, drawer: 'left', target: '.dancer-row', title: 'Velocidad', text: 'La velocidad promedio (m/s) se usa cuando le pedís a la app que calcule los tiempos de un recorrido según qué tan rápido se mueve.' },
      { app: 2, target: '.coreus-stage', title: 'Lugar de arranque', text: 'Arrastrá a cada uno a donde empieza. Esa es la Formación 1.', wait: 'drag' },
    ] },
    { id: 'musica', icon: '♪', name: 'Música y counts', desc: 'Canción, counts, segundos, tempo e imán', steps: [
      { app: 3, target: '.stage-song', title: 'Subir la canción', text: 'MP3 o M4A, desde Archivos. Queda guardada con la coreo.' },
      { app: 3, target: '.count-bar', title: 'La barra de counts', text: 'Frases de 8 tiempos. El casillero de color es el momento actual. Tocá uno para ir ahí.', wait: 'count' },
      { app: 3, target: '.stage-play', title: 'Reproducir', text: 'Play y pausa. La barra de counts sigue a la música.', wait: 'play' },
      { app: 3, target: '.time-unit', title: 'Counts o segundos', text: 'Si preferís trabajar en segundos, este botón cambia la barra.' },
      { app: 3, target: '.stage-exit', title: 'Si los counts no caen', text: 'Tocá SALIR, corregí el BPM en la barra de abajo y volvé con MODO ESCENARIO.' },
      { app: 3, more: true, target: MAS('IMÁN'), title: 'Imán al count', text: 'Con el IMÁN prendido, todo lo que marcás cae justo en un count.' },
    ] },
    { id: 'formaciones', icon: '▦', name: 'Formaciones', desc: 'Crear, figuras armadas, borrar y correr', steps: [
      { app: 3, target: '.stage-formations', title: 'Los cuadros', text: 'Cada cuadro es una formación; el número de abajo es frase·count. Tocá uno para ir a ese momento.' },
      { app: 3, target: '.stage-formations .add-formation', title: 'Crear', text: 'Copia la formación actual 8 counts después. Si antes tocás otro count, la crea ahí.', wait: 'formation' },
      { app: 3, target: '.coreus-stage', title: 'Mover', text: 'Arrastrá solo a quien cambia de lugar.', wait: 'drag' },
      { app: 3, target: RAIL('FORMAS'), title: 'Figuras armadas', text: 'FORMAS arma línea, dos líneas, V, diagonal, círculo o bloque. Abrila, elegí una figura y tocá el escenario para centrarla.', wait: 'preset-open' },
      { app: 3, place: 'left', target: '.preset-assign', title: 'Quién va a cada lugar', text: 'AUTOMÁTICO: la app manda a cada uno al lugar que le queda más cerca. MANUAL: tocás un número de la figura y después al bailarín (o al revés). Después, APLICAR.', wait: 'preset' },
      { app: 3, target: '.stage-formations .delete-formation', title: 'Borrar', text: 'La ✕ roja borra la formación en la que estás parado. La primera no se borra: es el arranque.' },
    ] },
    { id: 'grupo', icon: '⬚', name: 'Mover a varios y acomodar', desc: 'Lazo, todos, filas, repartir, espejo, 10 cm', steps: [
      { app: 3, target: RAIL('LAZO'), title: 'Lazo', text: 'Tocá LAZO y dibujá un círculo con el dedo alrededor de varios bailarines.', wait: 'lasso' },
      { app: 3, target: '.coreus-stage', title: 'Moverlos juntos', text: 'Arrastrá a cualquiera del grupo: se mueven todos manteniendo la distancia.', wait: 'drag' },
      { app: 3, prep: openIns(() => setInsFine(true)), place: 'left', target: '.precision-pad', title: 'Acomodar', text: 'EN FILA, EN COLUMNA, REPARTIR (misma distancia) y ESPEJAR izquierda↔derecha. Probá uno.', wait: 'arrange' },
      { app: 3, prep: openIns(() => setInsFine(true)), place: 'left', target: '.precision-pad', title: 'Ajuste fino', text: 'Las flechitas mueven 10 cm. TODOS elige a todo el elenco y ✕ SOLTAR deshace el grupo.' },
      { app: 3, prep: openIns(() => { clearGroup(); ensureSel(); setInsFine(true); }), place: 'left', target: '.partner-select', title: 'Espejo con pareja', text: 'Elegí una pareja: cuando movés a uno, el otro hace lo mismo del lado opuesto.' },
      { app: 3, more: true, target: MAS('GRILLA'), title: 'Grilla', text: 'Prendida, todo se pega cada 50 cm. Apagada, se mueve libre de a 10 cm.' },
    ] },
    { id: 'recorridos', icon: '〰', name: 'Recorridos', desc: 'Trazo, grabar, suave, curvo y borrar marcas', steps: [
      { app: 3, target: RAIL('TRAZO'), title: 'Trazo', text: 'Tocá TRAZO, apoyá el dedo en un bailarín y dibujá su camino hasta donde tiene que llegar.', wait: 'trazo' },
      { app: 3, prep: openIns(ensureSel), place: 'left', target: '.ins-ease', title: 'Suave o lineal', text: 'SUAVE arranca y frena de a poco; LINEAL va a velocidad pareja. Cambia el tramo hacia su próxima marca.' },
      { app: 3, prep: openIns(ensureSel), place: 'left', target: '.ins-curve', title: 'Curvo o recto', text: 'CURVO hace el tramo en arco. Arrastrá el punto rosa del escenario para darle la forma.' },
      { app: 3, target: '.rec-btn', title: 'Grabar', text: 'Elegí al bailarín, tocá GRABAR y arrastralo mientras suena la música. Tocá de nuevo para terminar.' },
      { app: 3, target: '.transport-delete', title: 'Borrar una marca', text: 'Borra la marca del bailarín elegido más cercana al momento actual.' },
      { app: 3, more: true, target: MAS('SIGUIENTE'), title: 'A dónde va cada uno', text: 'SIGUIENTE muestra con línea punteada el próximo destino de cada bailarín.' },
    ] },
    { id: 'transiciones', icon: '⇄', name: 'Transiciones', desc: 'Juntos, canon, ola, choques y momento', steps: [
      { app: 3, prep: toFormation(1), target: '.stage-formations .open-transition', title: 'Abrir', text: 'Parado en un cuadro (desde el 2), tocá ⇄ TRANSICIÓN para elegir cómo llegan a esa formación.', wait: 'transition-open' },
      { app: 3, place: 'left', target: '.transition-sheet .trans-modes', title: 'Juntos, canon u ola', text: 'JUNTOS: todos a la vez. CANON: uno detrás del otro. OLA: de izquierda a derecha.' },
      { app: 3, place: 'left', target: '#trans-counts', title: 'Cuánto tardan', text: 'LLEGAN EN: cuántos counts dura el traslado. En canon u ola también elegís cuánto espera cada uno.' },
      { app: 3, place: 'left', target: '.trans-apply', title: 'Aplicar', text: 'Tocá APLICAR TRANSICIÓN para que quede guardado.', wait: 'transition' },
      { app: 3, place: 'left', target: '.trans-cross', title: 'Choques', text: 'Si dos se pasan muy cerca, EVITAR CHOQUES curva los recorridos.' },
      { app: 3, place: 'left', target: '.trans-later', title: 'Correr la formación', text: '◀ y ▶ mueven la formación un count antes o después. Abajo también la podés borrar.' },
    ] },
    { id: 'revisar', icon: '◉', name: 'Revisar la coreo', desc: 'Cruces, vistas, mirada y balance', steps: [
      { app: 3, target: '.stage-topbar .cross-chip', title: 'Cruces', text: 'Cuando aparece ⚠ CRUCES, tocalo: te lleva al momento en que dos bailarines se pasan demasiado cerca.' },
      { app: 3, target: '.stage-topbar .view-toggle', title: 'Vistas', text: 'PÚBLICO muestra cómo se ve desde la platea; LIBRE lo gira en 3D. Se edita desde ARRIBA.' },
      { app: 3, prep: openIns(() => { ensureSel(); setInsFacing(true); }), place: 'left', target: '.ins-facing', title: 'Hacia dónde mira', text: 'Marcá hacia dónde está orientado el bailarín en este momento. Se ve como un abanico en el escenario.' },
      { app: 3, prep: openIns(ensureSel), place: 'left', target: '.stage-inspector', title: 'El panel', text: 'AHORA es dónde está; PRÓXIMA es cuándo y a dónde va después.' },
      { app: 3, more: true, target: MAS('BALANCE'), title: 'Balance', text: 'Muestra quién pasa más tiempo adelante, al centro o atrás, para repartir el protagonismo.' },
    ] },
    { id: 'luces', icon: '💡', name: 'Luces', desc: 'Spots, flashes y láser en el tiempo', steps: [
      { app: 3, more: true, target: MAS('LUCES'), title: 'Panel de luces', text: 'LUCES abre la lista de luces de la coreo.' },
      { app: 3, drawer: 'right', place: 'left', target: '.lights-panel', title: 'Sumar y ubicar', text: 'Sumá spots, flashes o láseres. Elegí una luz y tocá el escenario para ubicarla en ese momento, igual que a un bailarín; la intensidad también se marca en el tiempo.' },
    ] },
    { id: 'compartir', icon: '👥', name: 'Guardar y compartir', desc: 'Equipo, modo bailarín, bitácora y archivos', steps: [
      { app: 3, classic: true, target: '.hdr-team', title: 'Equipo', text: 'Guarda versiones de la pieza en esta tablet. Son las que se abren en MODO BAILARÍN.' },
      { app: 3, classic: true, target: '.hdr-dancer', title: 'Modo bailarín', text: 'Cada bailarín elige su nombre y ve su count en grande, qué hacer ahora, la frase en loop, más lento y en espejo.' },
      { app: 3, classic: true, target: '.hdr-bitacora', title: 'Bitácora', text: 'Fechas de ensayos y funciones del show.' },
      { app: 3, classic: true, target: '.hdr-download', title: 'Pasarla a otra tablet', text: '⬇ DESCARGAR guarda un archivo con la coreo. En la otra tablet se abre con ⬆ IMPORTAR. También sirve de copia de seguridad.' },
    ] },
  ];
  const [tourGuide, setTourGuide] = useState('inicio');
  const [tourIdx, setTourIdx] = useState(null);
  const [tourEnd, setTourEnd] = useState(false);
  const [guidesOpen, setGuidesOpen] = useState(false);
  const [welcome, setWelcome] = useState(null); // { hasSaved }
  const [guidesDone, setGuidesDone] = useState(() => { try { return JSON.parse(window.localStorage.getItem('coreus-guides-done') || '[]'); } catch (e) { return []; } });
  const guideOf = (id) => GUIDES.find((g) => g.id === id) || GUIDES[0];
  const TOUR = guideOf(tourGuide).steps;
  const tourSnapRef = useRef(null);
  const tourIdxRef = useRef(null);
  const tourWaitRef = useRef(null);
  tourIdxRef.current = tourIdx;
  tourWaitRef.current = tourIdx !== null && TOUR[tourIdx] ? TOUR[tourIdx].wait : null;
  const markWelcomeSeen = () => { try { window.localStorage.setItem('coreus-welcome-seen', '1'); } catch (e) { /* nada */ } };
  const startTour = (id = 'inicio') => {
    markWelcomeSeen();
    if (recording) stopRecordingAndSimplify();
    if (playing) { setPlaying(false); if (audioRef.current) { try { audioRef.current.pause(); } catch (e) { /* nada */ } } }
    setWelcome(null); setGuidesOpen(false); setMoreOpen(false); setOpenDrawer(null); setPresetSheet(null); setTransSheet(null); setShowBalance(false); setShowHelp(false);
    setTool('mover');
    tourSnapRef.current = { snap: snapshotState(), step, time: currentTimeRef.current };
    setTourGuide(id);
    setTourIdx(0);
  };
  const markGuideDone = (id) => setGuidesDone((d) => { const n = d.includes(id) ? d : [...d, id]; try { window.localStorage.setItem('coreus-guides-done', JSON.stringify(n)); } catch (e) { /* nada */ } return n; });
  const finishTour = (completed = false) => { if (completed) markGuideDone(tourGuide); setTourIdx(null); setTransSheet(null); setPresetSheet(null); setMoreOpen(false); setOpenDrawer(null); setTourEnd(true); };
  const tourNext = () => setTourIdx((i) => { if (i === null) return i; if (i >= TOUR.length - 1) { setTimeout(() => finishTour(true), 0); return i; } return i + 1; });
  const tourEvent = (name) => {
    const i = tourIdxRef.current;
    if (i === null || tourWaitRef.current !== name) return;
    setTimeout(() => setTourIdx((cur) => (cur === i ? cur + 1 : cur)), 700);
  };
  // Si avanzó más allá del último paso por una acción, termina la guía
  useEffect(() => { if (tourIdx !== null && tourIdx >= TOUR.length) finishTour(true); });
  // Cada paso lleva a la pantalla que corresponde y prepara lo que hace falta
  useEffect(() => {
    if (tourIdx === null || !TOUR[tourIdx]) return;
    const t = TOUR[tourIdx];
    if (step !== t.app) setStep(t.app);
    if (t.app === 3) {
      if (t.classic && stageFocus) setStageFocus(false);
      if (!t.classic && !stageFocus) { setStageFocus(true); setInspectorOpen(window.innerWidth >= 1080); }
    }
    setMoreOpen(!!t.more);
    setOpenDrawer(t.drawer && (compact || t.drawer === 'right') ? t.drawer : null);
    if (t.prep) setTimeout(t.prep, 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tourIdx, tourGuide]);
  // Ayudas de primera vez: una tarjetita la primera vez que se usa cada herramienta
  const hintOnce = (key, text) => {
    if (tourIdxRef.current !== null) return;
    let seen = [];
    try { seen = JSON.parse(window.localStorage.getItem('coreus-hints') || '[]'); } catch (e) { /* nada */ }
    if (seen.includes(key)) return;
    try { window.localStorage.setItem('coreus-hints', JSON.stringify([...seen, key])); } catch (e) { /* nada */ }
    setTimeout(() => showToast(text, 'info', null, null, 6500), 350);
  };
  const togglePlay = () => {
    // iPad/iPhone: el audio tiene que arrancar dentro del mismo toque, no después en un efecto
    const a = audioRef.current;
    if (a && audioUrl) { if (!playing) { try { a.currentTime = currentTime; } catch (e) {} a.play().catch(() => {}); } else a.pause(); }
    if (!playing) tourEvent('play');
    setPlaying((p) => !p);
  };
  const jumpToCrossing = (i) => {
    if (!crossings.length) return;
    const c = crossings[((i % crossings.length) + crossings.length) % crossings.length];
    setPlaying(false);
    setCurrentTime(c.time);
    setSelected({ type: 'dancer', id: c.b });
    setCrossIdx(i + 1);
  };
  const dancerName = (id) => dancers.find((d) => d.id === id)?.name || '?';
  const countLabel = (t) => `frase ${Math.floor(t / beatSec / 8) + 1} · count ${(Math.floor(t / beatSec) % 8) + 1}`;
  // Ancho FIJO por cada render (no depende de la ventana ni del layout de los paneles),
  // pero SÍ escala con el tamaño real del escenario que definiste en el paso 1 — así un
  // escenario grande no queda diminuto y uno chico no queda absurdamente ancho.
  const stageWidthCap = layoutMode === 'tablet' ? 900 : 1400;
  const stageWidthMin = layoutMode === 'tablet' ? 560 : 700;
  const STAGE_PX_WIDTH = Math.round(Math.min(stageWidthCap, Math.max(stageWidthMin, (gridCols + pad * 2) * (layoutMode === 'tablet' ? 46 : 52))));
  // Tope de ALTURA del escenario: si el header/timeline crecieron (muchos botones, dos filas
  // de controles), el lienzo se achica manteniendo su proporción en vez de cortarse contra el borde.
  // Presupuesto de espacio NO disponible para el lienzo: header + banners + StageInfo +
  // instrucciones + timeline (que ahora tiene 2 filas de controles: play/grabar/deshacer y
  // BPM/loop/counts) + paddings. Si esto queda corto, el lienzo se ve empujado y hay que scrollear
  // para verlo completo — mejor pecar de generoso acá.
  const railTop = 12 + (topH || 52) + 8; // debajo de la barra superior (en vertical ocupa dos filas)
  const tightStage = step === 3 && !stageFocus && mainH > 0 && mainH < 380; // poco alto: se oculta el texto de ayuda bajo el escenario
  const STAGE_MAX_HEIGHT = mainH > 0 ? `${Math.max(130, Math.min(stageFocus && step === 3 ? 1100 : 850, mainH - (stageFocus && step === 3 ? railTop + (dockH || 180) + 32 : (tightStage ? 118 : 152) + (compact && step === 3 ? 44 : 0))))}px` : step === 3 ? 'clamp(220px, calc(100dvh - 470px), 850px)' : 'clamp(260px, calc(100dvh - 330px), 850px)';

  const StepperNav = (
    <Stepper step={step} setStep={setStep} stageCount={stageElements.length} dancerCount={dancers.length} />
  );

  return (
    <>
      <style>{`
        * { box-sizing: border-box; }
        body { margin: 0; }

        html, body { -webkit-text-size-adjust: 100%; overscroll-behavior: none; }
        .app-shell { padding-left: env(safe-area-inset-left); padding-right: env(safe-area-inset-right); padding-bottom: env(safe-area-inset-bottom); }
        @media (pointer: coarse) {
          button, select, [role="button"] { min-height: 40px; }
          button { min-width: 40px; }
          button.icon-btn { min-width: 40px; min-height: 40px; }
          input:not([type="range"]):not([type="checkbox"]):not([type="radio"]) { min-height: 38px; font-size: 16px; }
          input[type="range"] { height: 28px; touch-action: pan-y; }
          input[type="checkbox"], input[type="radio"] { width: 22px; height: 22px; }
          * { -webkit-tap-highlight-color: transparent; -webkit-touch-callout: none; }
          svg { touch-action: none; user-select: none; -webkit-user-select: none; }
        }
        .mono { font-family: 'JetBrains Mono', ui-monospace, monospace; }
        .sans { font-family: 'Inter', system-ui, -apple-system, sans-serif; }
        input[type="range"] { height: 4px; }
        input[type="color"] { -webkit-appearance: none; appearance: none; }
        input[type="color"]::-webkit-color-swatch-wrapper { padding: 0; }
        input[type="color"]::-webkit-color-swatch { border: none; border-radius: 6px; }
        .btn { transition: background 120ms, border-color 120ms; }
        .btn:hover { background: #272238; }
        .primary-btn { transition: all 120ms; }
        .primary-btn:hover { background: #d8b4fe; box-shadow: 0 0 14px rgba(192,132,252,0.4); }
        .stage-lane::-webkit-scrollbar, aside::-webkit-scrollbar { width: 6px; height: 6px; }
        .stage-lane::-webkit-scrollbar-thumb, aside::-webkit-scrollbar-thumb { background: #272238; border-radius: 8px; }
        .num-input { background: #0a0910; border: 1px solid #272238; color: #f2e9db; padding: 3px 5px; border-radius: 6px; font-size: 11px; width: 56px; outline: none; font-family: 'JetBrains Mono', monospace; }
        .num-input:focus { border-color: #c084fc; }
        .role-pill { font-size: 9px; padding: 1px 5px; border-radius: 8px; letter-spacing: 0.1em; font-weight: 600; }
        /* Altura FIJA de la app: así los paneles laterales scrollean internamente y el
           timeline de abajo nunca se va fuera de pantalla aunque haya muchas marcas. */
        .app-shell { height: 100vh; height: 100dvh; overflow: hidden; }
        /* Modo bailarín apaisado: count e instrucción a la izquierda, escenario a la derecha */
        .dancer-body.landscape { display: grid !important; grid-template-columns: minmax(280px, 380px) minmax(0, 1fr); column-gap: 28px; row-gap: 0 !important; align-content: start; align-items: start; }
        .dancer-body.landscape > * { grid-column: 1; width: 100%; margin-bottom: 14px; }
        .dancer-body.landscape > .dancer-stage-wrap { grid-column: 2; grid-row: 1 / span 6; justify-self: center; max-width: min(1000px, calc((100vh - 335px) * 1.5)) !important; }
        .dancer-body.landscape .dancer-count { font-size: clamp(80px, 20vh, 200px) !important; }
        @media (prefers-reduced-motion: reduce) { .breathe-sel, .flow-trail { animation: none !important; } }
        /* Accesibilidad: foco visible para navegación por teclado */
        button:focus-visible, input:focus-visible, select:focus-visible, [tabindex]:focus-visible {
          outline: 2px solid #c084fc; outline-offset: 2px; border-radius: 6px;
        }
        button { -webkit-tap-highlight-color: transparent; }
        /* Botones de icono (×): área de toque real de 28px aunque el ícono sea chico */
        .icon-btn {
          min-width: 28px; min-height: 28px; display: inline-flex; align-items: center; justify-content: center;
          background: transparent; border: none; color: #8a83a0; cursor: pointer; font-size: 16px; border-radius: 8px;
          transition: background 120ms, color 120ms;
        }
        .icon-btn:hover { background: #272238; color: #ff8787; }
        /* Mientras suena, los paneles flotantes dejan el desenfoque (caro de recalcular en cada cuadro) y pasan a fondo casi opaco */
        .stage-mode.is-playing .stage-dock > div, .stage-mode.is-playing .stage-rail, .stage-mode.is-playing .stage-topbar > div,
        .stage-mode.is-playing .stage-inspector, .stage-mode.is-playing .stage-inspector-pill, .stage-mode.is-playing .stage-more, .stage-mode.is-playing .tool-chip {
          backdrop-filter: none !important; -webkit-backdrop-filter: none !important; background: rgba(22, 18, 34, 0.96) !important;
        }
        .count-cell.is-current { background: linear-gradient(120deg, #7dd3fc, #c084fc, #f472b6) !important; color: #0a0910 !important; }
        .count-cell.is-current .cc-f { color: #0a0910 !important; }
        .count-cell.is-current .cc-m { background: #0a0910 !important; }
        /* Firma visual del diseño: degradé cian→violeta→rosa para títulos de sección y acentos */
        .grad-text {
          background: linear-gradient(120deg, #7dd3fc, #c084fc, #f472b6);
          -webkit-background-clip: text; background-clip: text; color: transparent;
        }
        .grad-bg { background: linear-gradient(120deg, #7dd3fc, #c084fc, #f472b6) !important; color: #170f22 !important; }
        @keyframes breathe { 0%, 100% { transform: scale(1); } 50% { transform: scale(1.08); } }
        @keyframes slideIn { from { transform: translateX(-8px); opacity: 0.6; } to { transform: translateX(0); opacity: 1; } }
        .breathe-sel { animation: breathe 1.8s ease-in-out infinite; transform-origin: center; transform-box: fill-box; }
        @keyframes flowDash { to { stroke-dashoffset: -0.5; } }
        .flow-trail { stroke-dasharray: 6 9; animation: flowDash 1.2s linear infinite; }
        @keyframes softGlow { 0%, 100% { opacity: 0.5; } 50% { opacity: 0.95; } }
        .soft-glow { animation: softGlow 1.4s ease-in-out infinite; }
        /* Scrollbar consistente en toda la app, no solo en timeline/asides ya cubiertos */
        ::-webkit-scrollbar { width: 8px; height: 8px; }
        ::-webkit-scrollbar-thumb { background: #241f30; border-radius: 8px; }
        ::-webkit-scrollbar-thumb:hover { background: #57516c; }
        ::-webkit-scrollbar-track { background: transparent; }
      `}</style>
      {appMode === 'bailarin' ? (
        <DancerModeApp onExit={() => setAppMode('coreografo')} />
      ) : (
      <div className="sans app-shell" style={{ background: '#0a0910', color: '#f2e9db', display: 'flex', flexDirection: 'column' }}>
        {/* Top header */}
        {step === 3 && stageFocus ? null : (
        <header style={{ borderBottom: '1px solid #272238', padding: '10px 20px', flexShrink: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 20 }}>
              <div className="mono grad-text" style={{ fontSize: 11, letterSpacing: '0.25em', fontWeight: 700 }}>COREUS</div>
              {StepperNav}
              {currentShowId && (() => {
                const show = shows.find((s) => s.id === currentShowId);
                if (!show) return null;
                return (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, background: '#150f22', border: '1px solid #2a2440', borderRadius: 20, padding: '4px 6px 4px 10px' }}>
                    <span className="mono" style={{ fontSize: 9, color: '#f472b6', letterSpacing: '0.05em' }} title={show.name}>🎭 {show.name}</span>
                    <button onClick={() => goToAdjacentPiece(-1)} disabled={currentPieceIndex === 0} className="icon-btn" style={{ width: 22, height: 22, fontSize: 12, opacity: currentPieceIndex === 0 ? 0.3 : 1 }}>◀</button>
                    <span className="mono" style={{ fontSize: 9, color: '#f2e9db' }}>{currentPieceIndex + 1}/{show.pieceIds.length}</span>
                    <button onClick={() => goToAdjacentPiece(1)} disabled={currentPieceIndex >= show.pieceIds.length - 1} className="icon-btn" style={{ width: 22, height: 22, fontSize: 12, opacity: currentPieceIndex >= show.pieceIds.length - 1 ? 0.3 : 1 }}>▶</button>
                  </div>
                );
              })()}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end', rowGap: 6 }}>
              {hasArtifactStorage && (
                <span className="mono" style={{ fontSize: 9, color: saveStatus === 'saved' ? '#51cf66' : saveStatus === 'error' ? '#ff6b6b' : '#8a83a0', letterSpacing: '0.1em', display: 'flex', alignItems: 'center', gap: 4 }}>
                  <span style={{ width: 6, height: 6, borderRadius: 8, background: saveStatus === 'saved' ? '#51cf66' : saveStatus === 'error' ? '#ff6b6b' : '#8a83a0' }} />
                  {saveStatus === 'saving' ? 'GUARDANDO…' : saveStatus === 'error' ? 'ERROR AL GUARDAR' : 'GUARDADO'}
                </span>
              )}
              <button onClick={() => setGuidesOpen(true)} className="mono btn header-tutorial" title="Tutorial paso a paso"
                style={{ background: 'rgba(94,234,212,0.08)', color: '#5eead4', border: '1px solid rgba(94,234,212,0.4)', padding: '6px 10px', borderRadius: 8, fontSize: 10, cursor: 'pointer', letterSpacing: '0.1em', fontWeight: 700 }}>🎓 TUTORIAL</button>
              {hasArtifactStorage && (
                <button onClick={() => { setShowTeamPanel((s) => !s); setShowBitacoraPanel(false); setShowHelp(false); if (!showTeamPanel) { refreshTeamProjects(); refreshShows(); } }}
                  className="mono btn hdr-team" title="Guardar/abrir proyectos compartidos con el equipo"
                  style={{ background: showTeamPanel ? 'linear-gradient(120deg, #7dd3fc, #c084fc, #f472b6)' : '#17141f', color: showTeamPanel ? '#170f22' : '#f2e9db', border: '1px solid #272238', padding: '6px 10px', borderRadius: 8, fontSize: 10, cursor: 'pointer', letterSpacing: '0.1em', fontWeight: 700 }}>
                  👥 EQUIPO
                </button>
              )}
              {hasArtifactStorage && (
                <button onClick={() => setAppMode('bailarin')}
                  className="mono btn hdr-dancer" title="Vista simplificada de solo lectura para bailarines"
                  style={{ background: '#17141f', color: '#7dd3fc', border: '1px solid #272238', padding: '6px 10px', borderRadius: 8, fontSize: 10, cursor: 'pointer', letterSpacing: '0.1em', fontWeight: 700 }}>
                  🩰 MODO BAILARÍN
                </button>
              )}
              {hasArtifactStorage && (
                <button onClick={() => { setShowBitacoraPanel((s) => !s); setShowTeamPanel(false); setShowHelp(false); if (!showBitacoraPanel) { refreshShows(); if (currentShowId) setBitacoraShowId(currentShowId); } }}
                  className="mono btn hdr-bitacora" title="Fechas de ensayo y presentación del show"
                  style={{ background: showBitacoraPanel ? 'linear-gradient(120deg, #7dd3fc, #c084fc, #f472b6)' : '#17141f', color: showBitacoraPanel ? '#170f22' : '#f2e9db', border: '1px solid #272238', padding: '6px 10px', borderRadius: 8, fontSize: 10, cursor: 'pointer', letterSpacing: '0.1em', fontWeight: 700 }}>
                  📅 BITÁCORA
                </button>
              )}
              <button onClick={newProject} className="mono btn" title="Empezar un proyecto en blanco"
                style={{ background: '#17141f', color: '#8a83a0', border: '1px solid #272238', padding: '6px 10px', borderRadius: 8, fontSize: 10, cursor: 'pointer', letterSpacing: '0.1em' }}>
                ＋ NUEVO
              </button>
              <button onClick={exportProject} className="mono btn hdr-download" title="Descargar copia del proyecto (.json)"
                style={{ background: '#17141f', color: '#f2e9db', border: '1px solid #272238', padding: '6px 10px', borderRadius: 8, fontSize: 10, cursor: 'pointer', letterSpacing: '0.1em' }}>
                ⬇ DESCARGAR
              </button>
              <label className="mono btn hdr-import" title="Cargar un proyecto desde archivo .json"
                style={{ background: '#17141f', color: '#f2e9db', border: '1px solid #272238', padding: '6px 10px', borderRadius: 8, fontSize: 10, cursor: 'pointer', letterSpacing: '0.1em' }}>
                ⬆ IMPORTAR
                <input type="file" accept="application/json" style={{ display: 'none' }}
                  onChange={(e) => { const f = e.target.files?.[0]; if (f) importProject(f); e.target.value = ''; }} />
              </label>
              <div style={{ width: 1, height: 16, background: '#272238', margin: '0 2px' }} />
              <div style={{ display: 'none' }}
                title="Ajusta el ancho del lienzo del escenario para pantallas más chicas">
                <button onClick={() => setLayoutMode('desktop')} className="mono"
                  style={{ fontSize: 11, fontWeight: 600, padding: '6px 14px', border: 'none', cursor: 'pointer',
                    background: layoutMode === 'desktop' ? 'linear-gradient(120deg, #7dd3fc, #c084fc, #f472b6)' : 'transparent',
                    color: layoutMode === 'desktop' ? '#170f22' : '#8a83a0' }}>Escritorio</button>
                <button onClick={() => setLayoutMode('tablet')} className="mono"
                  style={{ fontSize: 11, fontWeight: 600, padding: '6px 14px', border: 'none', cursor: 'pointer',
                    background: layoutMode === 'tablet' ? 'linear-gradient(120deg, #7dd3fc, #c084fc, #f472b6)' : 'transparent',
                    color: layoutMode === 'tablet' ? '#170f22' : '#8a83a0' }}>Tablet</button>
              </div>
              {step === 3 && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end', rowGap: 6 }}>
                <div style={{ width: 1, height: 20, background: '#272238', margin: '0 4px' }} />
                <div style={{ display: 'flex', border: '1px solid #272238', borderRadius: 20, overflow: 'hidden' }}>
                  {['cenital', 'frontal', 'libre'].map((v) => (
                    <button key={v} onClick={() => setViewMode(v)} className="mono"
                      style={{
                        background: viewMode === v ? 'linear-gradient(120deg, #7dd3fc, #c084fc, #f472b6)' : '#17141f',
                        color: viewMode === v ? '#0a0910' : '#8a83a0',
                        border: 'none', padding: '6px 12px', fontSize: 10, letterSpacing: '0.15em',
                        cursor: 'pointer', fontWeight: 600,
                      }}>
                      {v === 'cenital' ? 'DESDE ARRIBA' : v === 'frontal' ? 'DESDE EL PÚBLICO' : 'VISTA LIBRE'}
                    </button>
                  ))}
                </div>
                <div style={{ width: 1, height: 20, background: '#272238', margin: '0 4px' }} />
                <label className="mono btn" style={{ fontSize: 10, letterSpacing: '0.1em', padding: '7px 12px', border: '1px solid #2a2440', borderRadius: 8, color: '#f2e9db', cursor: 'pointer' }}>
                  🎵 CARGAR CANCIÓN
                  <input type="file" accept="audio/*,.mp3,.m4a,.aac,.wav,.mp4" onChange={onAudioUpload} style={{ display: 'none' }} />
                </label>
                {detectingBpm && (
                  <span className="mono" style={{ fontSize: 9, color: '#7dd3fc', letterSpacing: '0.05em' }}>⏳ detectando tempo…</span>
                )}
                {audioStatus && !detectingBpm && (
                  <span className="mono" style={{ fontSize: 9, color: audioStatus.type === 'warn' ? '#f0abfc' : '#51cf66', letterSpacing: '0.02em', maxWidth: 340 }}>{audioStatus.msg}</span>
                )}
                <div className="mono" style={{ fontSize: 10, color: '#8a83a0', letterSpacing: '0.1em' }}>DURACIÓN</div>
                <NumInput min={1} max={3600} value={Math.round(duration)} onCommit={(v) => setDuration(Math.max(1, Math.round(v)))} />
                <span className="mono" style={{ fontSize: 10, color: '#8a83a0' }}>s</span>
                <div style={{ width: 1, height: 20, background: '#272238', margin: '0 4px' }} />
                <button onClick={() => { setShowHelp((s) => !s); setShowTeamPanel(false); setShowBitacoraPanel(false); }} className="btn mono" title="Ayuda"
                  style={{ background: showHelp ? '#c084fc' : '#17141f', color: showHelp ? '#0a0910' : '#8a83a0', border: '1px solid #272238', padding: '5px 10px', borderRadius: 8, fontSize: 12, cursor: 'pointer' }}>?</button>
                <button onClick={openPresets} className="btn mono" title="Formaciones rápidas: línea, V, círculo…"
                  style={{ background: presetSheet ? '#c084fc' : '#17141f', color: presetSheet ? '#0a0910' : '#f2e9db', border: '1px solid #272238', padding: '5px 10px', borderRadius: 8, fontSize: 10, letterSpacing: '0.1em', cursor: 'pointer', fontWeight: 700 }}>✦ FORMACIONES</button>
                <button onClick={() => { setShowBalance((v) => !v); setPresetSheet(null); setShowHelp(false); setShowTeamPanel(false); setShowBitacoraPanel(false); }} className="btn mono" title="Balance del elenco"
                  style={{ background: showBalance ? '#c084fc' : '#17141f', color: showBalance ? '#0a0910' : '#f2e9db', border: '1px solid #272238', padding: '5px 10px', borderRadius: 8, fontSize: 10, letterSpacing: '0.1em', cursor: 'pointer', fontWeight: 700 }}>📊 BALANCE</button>
                <button onClick={() => { enterStageMode(true); setInspectorOpen(isDesktop); setShowHelp(false); setShowTeamPanel(false); setShowBitacoraPanel(false); setShowBalance(false); }} className="btn mono" title="Escenario a pantalla completa con controles flotantes"
                  style={{ background: 'linear-gradient(120deg, #7dd3fc, #c084fc, #f472b6)', color: '#0a0910', border: 'none', padding: '6px 12px', borderRadius: 8, fontSize: 10, letterSpacing: '0.1em', cursor: 'pointer', fontWeight: 800 }}>⤢ MODO ESCENARIO</button>
              </div>
              )}
            </div>
          </div>
        </header>
        )}

        {/* Step-specific banner or help */}
        {restoredBanner && (
          <div style={{ background: '#12181a', borderBottom: '1px solid #1e3a24', padding: '8px 24px', flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span className="mono" style={{ fontSize: 11, color: '#51cf66', letterSpacing: '0.05em' }}>✓ Se restauró automáticamente tu última sesión guardada.</span>
            <button onClick={() => setRestoredBanner(false)} className="icon-btn" style={{ color: '#51cf66' }}>×</button>
          </div>
        )}
        {showTeamPanel && (
          <div style={{ position: 'relative', height: 0, zIndex: 70 }}>
          <div style={{ position: 'absolute', top: 0, left: 0, right: 0, boxShadow: '0 24px 48px rgba(0,0,0,0.65)', background: '#100e19', borderBottom: '1px solid #272238', padding: '14px 24px', flexShrink: 0, maxHeight: '72vh', overflowY: 'auto', WebkitOverflowScrolling: 'touch' }}>
            <button onClick={() => setShowTeamPanel(false)} className="icon-btn" title="Cerrar" style={{ position: 'sticky', top: 0, float: 'right', fontSize: 18, background: '#17141f', zIndex: 2 }}>×</button>
            <div style={{ maxWidth: 900 }}>
              <p className="mono" style={{ fontSize: 10, color: '#8a83a0', margin: '0 0 10px', lineHeight: 1.5, letterSpacing: '0.02em' }}>
                Estos proyectos quedan <span style={{ color: '#c084fc' }}>guardados en esta tablet</span>, separados de tu autoguardado, y son los que se abren en MODO BAILARÍN. Para pasarle la pieza a otra tablet usá ⬇ DESCARGAR y del otro lado ⬆ IMPORTAR.
              </p>
              <div style={{ marginBottom: 12 }}>
                <div className="mono" style={{ fontSize: 9, color: '#8a83a0', marginBottom: 4, letterSpacing: '0.1em' }}>NOTAS GENERALES DE LA PIEZA (las ven los bailarines)</div>
                <textarea value={generalNotes} onChange={(e) => setGeneralNotes(e.target.value)}
                  placeholder="Ej: Vestuario negro, entramos por stage left, atención al cambio de tempo en el count 24…"
                  className="mono" rows={2}
                  style={{ width: '100%', boxSizing: 'border-box', background: '#0a0910', border: '1px solid #272238', color: '#f2e9db', padding: '8px 10px', borderRadius: 8, fontSize: 12, outline: 'none', resize: 'vertical', fontFamily: 'inherit' }} />
              </div>
              <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
                <input type="text" placeholder="Nombre de la pieza (ej: Acto 2 - Vals)" value={teamSaveName}
                  onChange={(e) => setTeamSaveName(e.target.value)}
                  className="mono" style={{ flex: 1, background: '#0a0910', border: '1px solid #272238', color: '#f2e9db', padding: '7px 10px', borderRadius: 8, fontSize: 12, outline: 'none' }} />
                <button onClick={async () => { if (teamSaveName.trim()) { await saveToTeam(teamSaveName); setTeamSaveName(''); } }}
                  disabled={!teamSaveName.trim()}
                  className="mono grad-bg" style={{ padding: '7px 14px', border: 'none', borderRadius: 8, fontSize: 11, fontWeight: 700, cursor: teamSaveName.trim() ? 'pointer' : 'not-allowed', opacity: teamSaveName.trim() ? 1 : 0.4, letterSpacing: '0.05em' }}>
                  💾 GUARDAR PARA EL EQUIPO
                </button>
              </div>
              {teamLoading ? (
                <p className="mono" style={{ fontSize: 11, color: '#6f688a' }}>Cargando proyectos del equipo…</p>
              ) : teamProjects.length === 0 ? (
                <p className="mono" style={{ fontSize: 11, color: '#6f688a' }}>Todavía no hay proyectos guardados para el equipo. Sé el primero.</p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 200, overflowY: 'auto' }}>
                  {teamProjects.map((p) => (
                    <div key={p.id} style={{
                      display: 'flex', alignItems: 'center', gap: 8, padding: '7px 10px', borderRadius: 8,
                      background: currentTeamProjectId === p.id ? '#1c1730' : '#14121f',
                      border: currentTeamProjectId === p.id ? '1px solid #c084fc' : '1px solid #1c1a28',
                    }}>
                      <span className="mono" style={{ flex: 1, fontSize: 12, color: '#f2e9db' }}>{p.name}</span>
                      <span className="mono" style={{ fontSize: 9, color: '#6f688a' }}>{p.updatedAt ? new Date(p.updatedAt).toLocaleDateString() : ''}</span>
                      <button onClick={() => loadFromTeam(p.id)} className="mono btn"
                        style={{ padding: '4px 10px', background: '#272238', color: '#c084fc', border: 'none', borderRadius: 6, fontSize: 10, cursor: 'pointer', fontWeight: 700 }}>ABRIR</button>
                      <button onClick={() => deleteFromTeam(p.id)} className="icon-btn" title="Borrar del equipo" style={{ color: '#6f688a' }}>×</button>
                    </div>
                  ))}
                </div>
              )}

              <div style={{ borderTop: '1px dashed #272238', marginTop: 16, paddingTop: 14 }}>
                <div className="mono grad-text" style={{ fontSize: 11, letterSpacing: '0.15em', fontWeight: 700, marginBottom: 4 }}>🎭 SHOWS</div>
                <p className="mono" style={{ fontSize: 10, color: '#6f688a', margin: '0 0 10px', lineHeight: 1.5 }}>
                  Un show es una lista ordenada de piezas ya guardadas — para navegar un espectáculo completo (varios números seguidos) sin abrir y cerrar proyectos sueltos.
                </p>
                <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
                  <input type="text" placeholder="Nombre del show (ej: Función de fin de año)" value={newShowName}
                    onChange={(e) => setNewShowName(e.target.value)}
                    className="mono" style={{ flex: 1, background: '#0a0910', border: '1px solid #272238', color: '#f2e9db', padding: '7px 10px', borderRadius: 8, fontSize: 12, outline: 'none' }} />
                  <button onClick={async () => { if (newShowName.trim()) { await createShow(newShowName); setNewShowName(''); } }}
                    disabled={!newShowName.trim()}
                    className="mono btn" style={{ padding: '7px 14px', background: '#272238', color: '#f472b6', border: '1px solid #2a2440', borderRadius: 8, fontSize: 11, fontWeight: 700, cursor: newShowName.trim() ? 'pointer' : 'not-allowed', opacity: newShowName.trim() ? 1 : 0.4, letterSpacing: '0.05em' }}>
                    + CREAR SHOW
                  </button>
                </div>

                {showsLoading ? (
                  <p className="mono" style={{ fontSize: 11, color: '#6f688a' }}>Cargando shows…</p>
                ) : shows.length === 0 ? (
                  <p className="mono" style={{ fontSize: 11, color: '#6f688a' }}>Sin shows todavía.</p>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    {shows.map((show) => (
                      <div key={show.id} style={{ background: '#14121f', border: currentShowId === show.id ? '1px solid #f472b6' : '1px solid #1c1a28', borderRadius: 8, padding: '10px 12px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                          <span className="mono" style={{ fontSize: 12, color: '#f2e9db', fontWeight: 700 }}>{show.name}</span>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            <span className="mono" style={{ fontSize: 9, color: '#6f688a' }}>{show.pieceIds.length} pieza{show.pieceIds.length !== 1 ? 's' : ''}</span>
                            <button onClick={() => deleteShow(show.id)} className="icon-btn" title="Borrar show" style={{ color: '#6f688a' }}>×</button>
                          </div>
                        </div>
                        {show.pieceIds.length > 0 && (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 3, marginBottom: 8 }}>
                            {show.pieceIds.map((pid, idx) => {
                              const piece = teamProjects.find((p) => p.id === pid);
                              return (
                                <div key={pid} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '4px 6px', borderRadius: 6, background: currentShowId === show.id && currentPieceIndex === idx ? '#1c1730' : 'transparent' }}>
                                  <span className="mono" style={{ fontSize: 9, color: '#6f688a', minWidth: 16 }}>{idx + 1}.</span>
                                  <span className="mono" style={{ flex: 1, fontSize: 11, color: '#cfc7e0' }}>{piece?.name || pid}</span>
                                  <button onClick={() => movePieceInShow(show.id, idx, -1)} disabled={idx === 0} className="icon-btn" style={{ opacity: idx === 0 ? 0.3 : 1, fontSize: 12 }}>↑</button>
                                  <button onClick={() => movePieceInShow(show.id, idx, 1)} disabled={idx === show.pieceIds.length - 1} className="icon-btn" style={{ opacity: idx === show.pieceIds.length - 1 ? 0.3 : 1, fontSize: 12 }}>↓</button>
                                  <button onClick={() => openShowPiece(show.id, idx)} className="mono btn" style={{ padding: '3px 8px', background: '#272238', color: '#f472b6', border: 'none', borderRadius: 6, fontSize: 9, cursor: 'pointer', fontWeight: 700 }}>ABRIR</button>
                                  <button onClick={() => removePieceFromShow(show.id, pid)} className="icon-btn" title="Quitar del show (no borra la pieza)" style={{ color: '#6f688a' }}>×</button>
                                </div>
                              );
                            })}
                          </div>
                        )}
                        <div style={{ display: 'flex', gap: 6 }}>
                          <select value="" onChange={(e) => { if (e.target.value) addExistingProjectToShow(show.id, e.target.value); }}
                            className="mono" style={{ flex: 1, background: '#0a0910', border: '1px solid #272238', color: '#8a83a0', padding: '5px 6px', fontSize: 10, borderRadius: 6 }}>
                            <option value="">+ agregar pieza ya guardada…</option>
                            {teamProjects.filter((p) => !show.pieceIds.includes(p.id)).map((p) => (
                              <option key={p.id} value={p.id}>{p.name}</option>
                            ))}
                          </select>
                          <button onClick={async () => {
                              const name = window.prompt('Nombre de la nueva pieza para este show:');
                              if (name && name.trim()) await addCurrentAsPieceToShow(show.id, name);
                            }}
                            className="mono btn" style={{ padding: '5px 10px', background: '#272238', color: '#7dd3fc', border: '1px solid #2a2440', borderRadius: 6, fontSize: 9, cursor: 'pointer', fontWeight: 700 }}
                            title="Guarda el trabajo actual como pieza nueva y la agrega a este show">
                            + GUARDAR ACTUAL COMO PIEZA NUEVA
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
          </div>
        )}
        {showBitacoraPanel && (() => {
          const bShow = shows.find((s) => s.id === bitacoraShowId);
          const events = bShow?.bitacora?.events || [];
          return (
            <div style={{ position: 'relative', height: 0, zIndex: 70 }}>
            <div style={{ position: 'absolute', top: 0, left: 0, right: 0, boxShadow: '0 24px 48px rgba(0,0,0,0.65)', background: '#100e19', borderBottom: '1px solid #272238', padding: '14px 24px', flexShrink: 0, maxHeight: '72vh', overflowY: 'auto', WebkitOverflowScrolling: 'touch' }}>
              <button onClick={() => setShowBitacoraPanel(false)} className="icon-btn" title="Cerrar" style={{ position: 'sticky', top: 0, float: 'right', fontSize: 18, background: '#17141f', zIndex: 2 }}>×</button>
              <div style={{ maxWidth: 700 }}>
                <div className="mono grad-text" style={{ fontSize: 11, letterSpacing: '0.15em', fontWeight: 700, marginBottom: 4 }}>📅 BITÁCORA DEL SHOW</div>
                <p className="mono" style={{ fontSize: 10, color: '#6f688a', margin: '0 0 10px', lineHeight: 1.5 }}>
                  Fechas de ensayo y presentación. Las notas "para bailarines" las ve todo el equipo en Modo Bailarín; las notas "para mí" son privadas, solo vos las ves acá.
                </p>

                <div className="mono" style={{ fontSize: 9, color: '#8a83a0', marginBottom: 4, letterSpacing: '0.1em' }}>SHOW</div>
                <select value={bitacoraShowId || ''} onChange={(e) => { setBitacoraShowId(e.target.value || null); setBitacoraDraft(null); }}
                  className="mono" style={{ width: '100%', background: '#0a0910', border: '1px solid #272238', color: '#f2e9db', padding: '7px 10px', borderRadius: 8, fontSize: 12, outline: 'none', marginBottom: 14 }}>
                  <option value="">— elegir show —</option>
                  {shows.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>

                {!bitacoraShowId ? (
                  <p className="mono" style={{ fontSize: 11, color: '#6f688a' }}>
                    {shows.length === 0 ? 'Todavía no tenés ningún show creado — armá uno primero en "👥 EQUIPO".' : 'Elegí un show arriba para ver o cargar sus fechas.'}
                  </p>
                ) : (
                  <>
                    {bitacoraDraft ? (
                      <div style={{ background: '#14121f', border: '1px solid #2a2440', borderRadius: 10, padding: 12, marginBottom: 14 }}>
                        <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
                          <button onClick={() => setBitacoraDraft({ ...bitacoraDraft, type: 'ensayo' })} className="mono"
                            style={{ flex: 1, padding: '6px 4px', borderRadius: 8, fontSize: 10, cursor: 'pointer', fontWeight: 700, border: 'none',
                              background: bitacoraDraft.type === 'ensayo' ? '#7dd3fc' : '#1c1a28', color: bitacoraDraft.type === 'ensayo' ? '#170f22' : '#8a83a0' }}>💃 ENSAYO</button>
                          <button onClick={() => setBitacoraDraft({ ...bitacoraDraft, type: 'presentacion' })} className="mono"
                            style={{ flex: 1, padding: '6px 4px', borderRadius: 8, fontSize: 10, cursor: 'pointer', fontWeight: 700, border: 'none',
                              background: bitacoraDraft.type === 'presentacion' ? '#f472b6' : '#1c1a28', color: bitacoraDraft.type === 'presentacion' ? '#170f22' : '#8a83a0' }}>🎭 PRESENTACIÓN</button>
                        </div>
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 8 }}>
                          <div>
                            <div className="mono" style={{ fontSize: 9, color: '#8a83a0', marginBottom: 3 }}>FECHA</div>
                            <input type="date" value={bitacoraDraft.date} onChange={(e) => setBitacoraDraft({ ...bitacoraDraft, date: e.target.value })}
                              className="mono" style={{ width: '100%', boxSizing: 'border-box', background: '#0a0910', border: '1px solid #272238', color: '#f2e9db', padding: '6px 8px', borderRadius: 6, fontSize: 12, outline: 'none' }} />
                          </div>
                          <div>
                            <div className="mono" style={{ fontSize: 9, color: '#8a83a0', marginBottom: 3 }}>HORA (opcional)</div>
                            <input type="time" value={bitacoraDraft.time} onChange={(e) => setBitacoraDraft({ ...bitacoraDraft, time: e.target.value })}
                              className="mono" style={{ width: '100%', boxSizing: 'border-box', background: '#0a0910', border: '1px solid #272238', color: '#f2e9db', padding: '6px 8px', borderRadius: 6, fontSize: 12, outline: 'none' }} />
                          </div>
                        </div>
                        <input type="text" placeholder="Título (ej: Ensayo general, Estreno…)" value={bitacoraDraft.title}
                          onChange={(e) => setBitacoraDraft({ ...bitacoraDraft, title: e.target.value })}
                          className="mono" style={{ width: '100%', boxSizing: 'border-box', background: '#0a0910', border: '1px solid #272238', color: '#f2e9db', padding: '7px 10px', borderRadius: 6, fontSize: 12, outline: 'none', marginBottom: 8 }} />
                        <input type="text" placeholder="Lugar (opcional)" value={bitacoraDraft.location}
                          onChange={(e) => setBitacoraDraft({ ...bitacoraDraft, location: e.target.value })}
                          className="mono" style={{ width: '100%', boxSizing: 'border-box', background: '#0a0910', border: '1px solid #272238', color: '#f2e9db', padding: '7px 10px', borderRadius: 6, fontSize: 12, outline: 'none', marginBottom: 8 }} />
                        <div className="mono" style={{ fontSize: 9, color: '#7dd3fc', marginBottom: 3 }}>NOTA PARA BAILARINES (la ve todo el equipo)</div>
                        <textarea rows={2} placeholder="Ej: Traer zapatillas nuevas, llegar 15 min antes…" value={bitacoraDraft.notesForDancers}
                          onChange={(e) => setBitacoraDraft({ ...bitacoraDraft, notesForDancers: e.target.value })}
                          className="mono" style={{ width: '100%', boxSizing: 'border-box', background: '#0a0910', border: '1px solid #272238', color: '#f2e9db', padding: '7px 10px', borderRadius: 6, fontSize: 12, outline: 'none', resize: 'vertical', fontFamily: 'inherit', marginBottom: 8 }} />
                        <div className="mono" style={{ fontSize: 9, color: '#6f688a', marginBottom: 3 }}>🔒 NOTA PARA MÍ (privada, no la ven los bailarines)</div>
                        <textarea rows={2} placeholder="Ej: Falta terminar el cambio de luces del final…" value={bitacoraDraft.notesForSelf}
                          onChange={(e) => setBitacoraDraft({ ...bitacoraDraft, notesForSelf: e.target.value })}
                          className="mono" style={{ width: '100%', boxSizing: 'border-box', background: '#0a0910', border: '1px solid #272238', color: '#f2e9db', padding: '7px 10px', borderRadius: 6, fontSize: 12, outline: 'none', resize: 'vertical', fontFamily: 'inherit', marginBottom: 10 }} />
                        <div style={{ display: 'flex', gap: 8 }}>
                          <button onClick={async () => { if (bitacoraDraft.date) { await saveBitacoraEvent(bitacoraShowId, bitacoraDraft); setBitacoraDraft(null); } }}
                            disabled={!bitacoraDraft.date}
                            className="mono grad-bg" style={{ flex: 1, padding: '8px', border: 'none', borderRadius: 8, fontSize: 11, fontWeight: 700, cursor: bitacoraDraft.date ? 'pointer' : 'not-allowed', opacity: bitacoraDraft.date ? 1 : 0.4 }}>
                            GUARDAR FECHA
                          </button>
                          <button onClick={() => setBitacoraDraft(null)} className="mono btn" style={{ padding: '8px 14px', background: '#17141f', color: '#8a83a0', border: '1px solid #272238', borderRadius: 8, fontSize: 11, cursor: 'pointer' }}>
                            CANCELAR
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button onClick={() => setBitacoraDraft({ id: `ev${Date.now()}`, type: 'ensayo', date: new Date().toISOString().slice(0, 10), time: '', title: '', location: '', notesForDancers: '', notesForSelf: '' })}
                        className="mono btn" style={{ width: '100%', padding: '8px', background: '#272238', color: '#c084fc', border: '1px solid #2a2440', borderRadius: 8, fontSize: 11, fontWeight: 700, cursor: 'pointer', letterSpacing: '0.05em', marginBottom: 12 }}>
                        + AGREGAR FECHA
                      </button>
                    )}

                    <div style={{ maxHeight: 320, overflowY: 'auto' }}>
                      <BitacoraEventList events={events}
                        onEdit={(ev) => setBitacoraDraft(ev)}
                        onDelete={(id) => deleteBitacoraEvent(bitacoraShowId, id)} />
                    </div>
                  </>
                )}
              </div>
            </div>
            </div>
          );
        })()}
        {step === 1 && <IntroBanner
          title="1 · Escenario"
          text="Poné las medidas reales y sumá tarimas o rampas si las hay. Después, SIGUIENTE." />}
        {step === 2 && <IntroBanner
          title="2 · Bailarines"
          text="Sumá a cada bailarín y arrastralo a su lugar de arranque." />}
        {step === 3 && showBalance && balance && (
          <div style={{ position: 'relative', height: 0, zIndex: 70 }}>
            <div className="balance-panel" style={{ position: 'absolute', top: stageFocus ? 70 : 0, left: 0, right: 0, margin: '0 auto', maxWidth: 980, background: '#100e19', border: '1px solid #272238', borderRadius: stageFocus ? 20 : 0, padding: '16px 22px', maxHeight: '74vh', overflowY: 'auto', boxShadow: '0 24px 48px rgba(0,0,0,0.65)' }}>
              <BalancePanel balance={balance} dancers={dancers} gridCols={gridCols} gridRows={gridRows} onClose={() => setShowBalance(false)} />
            </div>
          </div>
        )}
        {toast && (
          <div role="status" aria-live="polite" className="app-toast"
            style={{ ...GLASS, position: 'fixed', left: '50%', transform: 'translateX(-50%)', bottom: 'calc(env(safe-area-inset-bottom, 0px) + 128px)', zIndex: 120,
              maxWidth: 'min(620px, calc(100vw - 32px))', borderRadius: 18, padding: '12px 14px 12px 18px', display: 'flex', alignItems: 'center', gap: 12,
              border: '1px solid ' + (toast.kind === 'warn' ? 'rgba(252,211,77,.55)' : toast.kind === 'ok' ? 'rgba(94,234,212,.5)' : 'rgba(255,255,255,.15)') }}>
            <span style={{ fontSize: 14, fontWeight: 600, color: toast.kind === 'warn' ? '#fcd34d' : '#f2e9db' }}>{toast.text}</span>
            {toast.action && (
              <button onClick={() => { const a = toast.action; setToast(null); a(); }} className="mono"
                style={{ flexShrink: 0, background: 'linear-gradient(120deg, #7dd3fc, #c084fc, #f472b6)', color: '#0a0910', border: 'none', padding: '9px 12px', borderRadius: 12, fontSize: 10, fontWeight: 800, letterSpacing: '0.1em', cursor: 'pointer' }}>
                {toast.actionLabel}
              </button>
            )}
          </div>
        )}
        {welcome && tourIdx === null && (
          <WelcomeModal hasSaved={welcome.hasSaved} onTour={() => startTour('inicio')}
            onDemo={() => { markWelcomeSeen(); setWelcome(null); loadProjectData(demoProject()); setStep(3); currentTimeRef.current = 0; setCurrentTime(0); setSelected({ type: 'dancer', id: 1 }); showToast('Coreo de ejemplo cargada: tocá los cuadros de abajo y dale ▶', 'ok', null, null, 4000); }}
            onClose={() => { markWelcomeSeen(); setWelcome(null); }} />
        )}
        {guidesOpen && <GuidesMenu guides={GUIDES} done={guidesDone} onPick={(id) => startTour(id)} onClose={() => setGuidesOpen(false)} />}
        {tourIdx !== null && TOUR[tourIdx] && (
          <TourCoach step={TOUR[tourIdx]} index={tourIdx} total={TOUR.length}
            onNext={tourNext} onPrev={() => setTourIdx((i) => Math.max(0, i - 1))} onSkip={() => finishTour(false)} />
        )}
        {tourEnd && (
          <TourEnd guideName={guideOf(tourGuide).name} onMore={() => { setTourEnd(false); setGuidesOpen(true); }} onKeep={() => setTourEnd(false)}
            onRevert={() => { const t = tourSnapRef.current; setTourEnd(false); if (t) { applySnapshot(t.snap); setStep(t.step); currentTimeRef.current = t.time; setCurrentTime(t.time); } showToast('Volvimos a como estaba antes del tutorial', 'ok', null, null, 2500); }} />
        )}
        {step === 3 && transSheet && transitionInfo && (
          <TransitionSheet info={transitionInfo} sheet={transSheet} setSheet={setTransSheet} label={countLabel}
            onApply={applyTransition} onAvoid={avoidCollisions} onPlay={() => { const tA = transitionInfo.tA; setTransSheet(null); playFrom(tA); }}
            onShift={(d) => shiftFormation(transitionInfo.f, d)} onDelete={() => deleteFormation(transitionInfo.f)}
            onClose={() => setTransSheet(null)} wide={isDesktop || (vpWidth > vpHeight && vpWidth >= 1000)} />
        )}
        {step === 3 && presetSheet && (
          <PresetSheet sheet={presetSheet} setSheet={setPresetSheet} dancersCount={dancers.length} timeLabel={fmt(currentTime)}
            dancers={dancers} mapping={presetMapping()} stats={presetStats} onMode={setPresetMode} onAssign={presetAssign}
            onApply={applyPreset} onClose={() => setPresetSheet(null)} wide={isDesktop || (vpWidth > vpHeight && vpWidth >= 1000)} />
        )}
        {step === 3 && showHelp && <div style={{ position: 'relative', height: 0, zIndex: 70 }}><div style={{ position: 'absolute', top: 0, left: 0, right: 0, boxShadow: '0 24px 48px rgba(0,0,0,0.65)', }}><HelpPanel onClose={() => setShowHelp(false)} /></div></div>}

        {/* MAIN CONTENT — differs by step */}
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
          {/* STEP 1 — Escenario */}
          {step === 1 && (() => {
            const panelContent = (
              <>
                <div className="stage-size" style={{ marginBottom: 16, padding: '10px 12px', background: '#14121f', border: '1px solid #1c1a28', borderRadius: 8 }}>
                  <div className="mono" style={{ fontSize: 10, color: '#8a83a0', letterSpacing: '0.2em', marginBottom: 2, fontWeight: 700 }}>MEDIDAS DEL ESCENARIO</div>
                  <div className="mono" style={{ fontSize: 9, color: '#57516c', marginBottom: 8 }}>cada cuadro de la grilla = 1 metro real</div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                    <NumField label="ANCHO (X)" value={gridCols} min={4} max={40} step={1} unit="m" onBeginEdit={pushHistory} onChange={(v) => setGridCols(Math.max(4, v))} />
                    <NumField label="FONDO (Y)" value={gridRows} min={4} max={30} step={1} unit="m" onBeginEdit={pushHistory} onChange={(v) => setGridRows(Math.max(4, v))} />
                  </div>
                </div>

                <div style={{ marginBottom: 16 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                    <div className="mono grad-text" style={{ fontSize: 10, letterSpacing: '0.2em', fontWeight: 700 }}>PANTALLAS · {screens.length}</div>
                    <button onClick={() => { pushHistory(); setScreens([...screens, { id: `sc${Date.now()}`, side: 'back', width: 6, height: 3 }]); }}
                      className="mono btn add-screen" style={{ padding: '4px 8px', background: '#272238', color: '#7dd3fc', border: '1px solid #2a2440', borderRadius: 8, fontSize: 9, cursor: 'pointer', letterSpacing: '0.1em', fontWeight: 700 }}>+ PANTALLA</button>
                  </div>
                  {screens.map((sc) => (
                    <div key={sc.id} style={{ padding: '8px 10px', borderRadius: 8, marginBottom: 5, background: '#14121f', border: '1px solid #1c1a28' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span style={{ color: '#7dd3fc', fontSize: 13 }}>▭</span>
                        <select value={sc.side} onChange={(e) => setScreens(screens.map((s) => s.id === sc.id ? { ...s, side: e.target.value } : s))}
                          className="mono" style={{ flex: 1, minWidth: 0, width: '100%', background: '#0a0910', border: '1px solid #272238', color: '#f2e9db', padding: '3px 4px', fontSize: 11, borderRadius: 6 }}>
                          <option value="back">Fondo (upstage)</option>
                          <option value="left">Lateral izquierdo (mira hacia adentro)</option>
                          <option value="right">Lateral derecho (mira hacia adentro)</option>
                          <option value="front-left">Esquina frontal izq. (angulada, mira al público)</option>
                          <option value="front-right">Esquina frontal der. (angulada, mira al público)</option>
                        </select>
                        <button onClick={() => setScreens(screens.filter((s) => s.id !== sc.id))} className="icon-btn" title="Eliminar pantalla">×</button>
                      </div>
                      <div style={{ marginTop: 6, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                        <NumField label="ANCHO" value={sc.width} min={1} max={20} step={0.5} unit="m" onBeginEdit={pushHistory} onChange={(v) => setScreens(screens.map((s) => s.id === sc.id ? { ...s, width: v } : s))} />
                        <NumField label="ALTURA" value={sc.height} min={0.5} max={10} step={0.5} unit="m" onBeginEdit={pushHistory} onChange={(v) => setScreens(screens.map((s) => s.id === sc.id ? { ...s, height: v } : s))} />
                      </div>
                    </div>
                  ))}
                  {screens.length === 0 && <p className="mono" style={{ fontSize: 10, color: '#6f688a' }}>Sin pantallas LED configuradas.</p>}
                </div>

                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', rowGap: 6, columnGap: 8, marginBottom: 10 }}>
                  <div className="mono grad-text" style={{ fontSize: 11, letterSpacing: '0.2em', fontWeight: 700 }}>PLATAFORMAS · {stageElements.length}</div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                    <button onClick={() => addStageElement('platform')} className="mono btn add-platform" style={{ padding: '5px 8px', background: '#272238', color: '#c084fc', border: '1px solid #2a2440', borderRadius: 8, fontSize: 10, cursor: 'pointer', letterSpacing: '0.1em', fontWeight: 700 }}>+ PLATAFORMA</button>
                    <button onClick={() => addStageElement('ramp')} className="mono btn" style={{ padding: '5px 8px', background: '#272238', color: '#c084fc', border: '1px solid #2a2440', borderRadius: 8, fontSize: 10, cursor: 'pointer', letterSpacing: '0.1em', fontWeight: 700 }}>+ RAMPA</button>
                    <button onClick={() => addStageElement('stairs')} className="mono btn" style={{ padding: '5px 8px', background: '#272238', color: '#c084fc', border: '1px solid #2a2440', borderRadius: 8, fontSize: 10, cursor: 'pointer', letterSpacing: '0.1em', fontWeight: 700 }}>+ ESCALERA</button>
                  </div>
                </div>
                {stageElements.length === 0 && (
                  <EmptyHint text="Todavía no hay plataformas. Tocá los botones de arriba para agregar tu primera tarima o rampa." />
                )}
                {stageElements.map((el) => (
                  <StageElementRow key={el.id} el={el}
                    selected={selected?.type === 'stage' && selected.id === el.id}
                    onSelect={() => setSelected({ type: 'stage', id: el.id })}
                    onUpdate={(patch) => updateStageElement(el.id, patch)}
                    onBeginEdit={pushHistory}
                    onRemove={() => removeStageElement(el.id)} />
                ))}
              </>
            );
            return (
              <div style={{ display: 'flex', flex: 1, minHeight: 0, position: 'relative' }}>
                {compact && (
                  <button onClick={() => setOpenDrawer('left')} className="mono btn" style={{
                    position: 'absolute', top: 12, left: 12, zIndex: 5, display: 'flex', alignItems: 'center', gap: 6,
                    background: '#14121f', border: '1px solid #272238', color: '#f2e9db', padding: '8px 12px', borderRadius: 20, fontSize: 10, letterSpacing: '0.1em', fontWeight: 700, cursor: 'pointer',
                    boxShadow: '0 2px 10px rgba(0,0,0,0.4)',
                  }}>☰ ESCENARIO ({stageElements.length + screens.length})</button>
                )}
                {compact ? (
                  <MobileDrawer open={openDrawer === 'left'} onClose={() => setOpenDrawer(null)} title="ESCENARIO" side="left">
                    {panelContent}
                  </MobileDrawer>
                ) : (
                  <aside style={{ width: 300, background: '#100e19', borderRight: '1px solid #272238', padding: '14px', overflowY: 'auto' }}>
                    {panelContent}
                  </aside>
                )}
                <main style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', padding: '20px', background: '#08070c', overflowY: 'auto', minHeight: 0, position: 'relative' }} ref={setMainEl}>
                  {compact && <div style={{ height: 32 }} />}
                  <ViewToggleInline viewMode={viewMode} setViewMode={setViewMode} />
                  <div style={{ marginTop: 10, width: '100%' }}>
                  <StageFrame width={STAGE_PX_WIDTH}>
                    {viewMode === 'cenital' ? (
                      <CenitalView svgRef={stageRef} gridCols={gridCols} gridRows={gridRows} pad={pad} maxHeight={STAGE_MAX_HEIGHT}
                        stageElements={stageElements} renderedDancers={[]} renderedLights={[]} lights={[]}
                        keyframes={[]} currentTime={0} selected={selected} trail={null}
                        entityColor={entityColor} flashOverlay={[]} onPoint={handleStagePoint} screens={screens}
                        onMoveStageElement={(id, x, y) => updateStageElement(id, { x, y })}
                        onResizeStageElement={(id, patch) => updateStageElement(id, patch)}
                        onBeginStageEdit={pushHistory} />
                    ) : viewMode === 'frontal' ? (
                      <FrontalView svgRef={stageRef} gridCols={gridCols} gridRows={gridRows} pad={pad} maxHeight={STAGE_MAX_HEIGHT}
                        stageElements={stageElements} renderedDancers={[]} renderedLights={[]}
                        flashOverlay={[]} selected={selected} lights={[]} screens={screens} />
                    ) : (
                      <FreeView gridCols={gridCols} gridRows={gridRows} maxHeight={STAGE_MAX_HEIGHT}
                        stageElements={stageElements} renderedDancers={[]} renderedLights={[]}
                        flashOverlay={[]} selected={selected} lights={[]} screens={screens}
                        azimuth={freeAzimuth} elevation={freeElevation} setAzimuth={setFreeAzimuth} setElevation={setFreeElevation}
                        onSelectStageElement={(id) => setSelected({ type: 'stage', id })}
                        onMoveStageElement={(id, x, y) => updateStageElement(id, { x, y })}
                        onBeginStageEdit={pushHistory} />
                    )}
                  </StageFrame>
                  </div>
                </main>
              </div>
            );
          })()}

          {/* STEP 2 — Bailarines */}
          {step === 2 && (() => {
            const panelContent = (
              <>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                  <div className="mono" style={{ fontSize: 11, color: '#f2e9db', letterSpacing: '0.2em', fontWeight: 700 }}>BAILARINES · {dancers.length}</div>
                  <button onClick={addDancer} className="mono btn add-dancer" style={{ padding: '5px 10px', background: '#272238', color: '#c084fc', border: '1px solid #2a2440', borderRadius: 8, fontSize: 10, cursor: 'pointer', letterSpacing: '0.1em', fontWeight: 700 }}>+ BAILARÍN</button>
                </div>
                {dancers.length === 0 && (
                  <EmptyHint text="Sumá al primer bailarín. Vas a poder configurar su nombre, color, rol y velocidad promedio." />
                )}
                {dancers.map((d) => {
                  const isSel = selected?.type === 'dancer' && selected.id === d.id;
                  return (
                    <DancerRow key={d.id} d={d} selected={isSel} keyframeCount={0} showConfig
                      onSelect={() => setSelected({ type: 'dancer', id: d.id })}
                      onRename={(name) => updateDancer(d.id, { name })}
                      onRoleToggle={() => updateDancer(d.id, { role: d.role === 'principal' ? 'secundario' : 'principal' })}
                      onSpeedChange={(v) => updateDancer(d.id, { defaultSpeed: v })}
                      onColorChange={(c) => updateDancer(d.id, { color: c })}
                      onBeginEdit={pushHistory}
                      onRemove={() => removeDancer(d.id)} />
                  );
                })}
                <TipBox title="💡 Referencia de velocidad"
                  text="Caminata suave: 1.0 m/s · Caminata firme: 1.5 m/s · Trote: 2.0 m/s · Corrida: 2.5–3.0 m/s · Sostenido/adagio: 0.3–0.5 m/s" />
              </>
            );
            return (
              <div style={{ display: 'flex', flex: 1, minHeight: 0, position: 'relative' }}>
                {compact && (
                  <button onClick={() => setOpenDrawer('left')} className="mono btn" style={{
                    position: 'absolute', top: 12, left: 12, zIndex: 5, display: 'flex', alignItems: 'center', gap: 6,
                    background: '#14121f', border: '1px solid #272238', color: '#f2e9db', padding: '8px 12px', borderRadius: 20, fontSize: 10, letterSpacing: '0.1em', fontWeight: 700, cursor: 'pointer',
                    boxShadow: '0 2px 10px rgba(0,0,0,0.4)',
                  }}>☰ BAILARINES ({dancers.length})</button>
                )}
                {compact ? (
                  <MobileDrawer open={openDrawer === 'left'} onClose={() => setOpenDrawer(null)} title="BAILARINES" side="left">
                    {panelContent}
                  </MobileDrawer>
                ) : (
                  <aside style={{ width: 340, background: '#100e19', borderRight: '1px solid #272238', padding: '14px', overflowY: 'auto' }}>
                    {panelContent}
                  </aside>
                )}
                <main style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', padding: '20px', background: '#08070c', overflowY: 'auto', minHeight: 0, position: 'relative' }} ref={setMainEl}>
                  <div className="mono" style={{ fontSize: 10, color: selected?.type === 'dancer' ? '#c084fc' : '#8a83a0', letterSpacing: '0.1em', marginBottom: 10, marginTop: compact ? 40 : 0, textAlign: 'center' }}>
                    {selected?.type === 'dancer' ? `TOCÁ EL ESCENARIO PARA UBICAR A ${dancers.find((d) => d.id === selected.id)?.name || ''}` : 'SELECCIONÁ UN BAILARÍN PARA UBICARLO'}
                  </div>
                  <StageFrame width={STAGE_PX_WIDTH}>
                    <CenitalView svgRef={stageRef} gridCols={gridCols} gridRows={gridRows} pad={pad} maxHeight={STAGE_MAX_HEIGHT}
                      stageElements={stageElements} renderedDancers={renderedDancersAtZero} renderedLights={[]} lights={[]}
                      keyframes={keyframes} currentTime={0} selected={selected?.type === 'dancer' ? selected : null} trail={null}
                      entityColor={entityColor} flashOverlay={[]} onPoint={handleStep2Point}
                      interactive tool="mover" groupIds={groupActive ? formationIds : []}
                      onDancerTap={(id) => { if (groupActive && !formationIds.includes(id)) clearGroup(); setSelected({ type: 'dancer', id }); }}
                      onDancerDragStart={onDancerDragStart} onDancerDragMove={onDancerDragMove} onDancerDragEnd={onDancerDragEnd} />
                  </StageFrame>
                  <p className="mono" style={{ fontSize: 10, color: '#6f688a', marginTop: 10, letterSpacing: '0.05em' }}>
                    Esta es la posición de arranque (t=0). El próximo paso es solo para los trayectos y tiempos.
                  </p>
                </main>
              </div>
            );
          })()}

          {/* STEP 3 — Coreografía completa */}
          {step === 3 && (() => {
            const leftPanelContent = (
              <>
                <div style={{ marginBottom: 18 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', rowGap: 6, columnGap: 8, marginBottom: 8 }}>
                    <div className="mono" style={{ fontSize: 10, color: '#8a83a0', letterSpacing: '0.2em' }}>ESCENARIO · {stageElements.length}</div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 3 }}>
                      <button onClick={() => addStageElement('platform')} className="mono btn add-platform" style={{ padding: '2px 6px', background: '#272238', color: '#f2e9db', border: 'none', borderRadius: 6, fontSize: 9, cursor: 'pointer', letterSpacing: '0.1em' }}>+ PLAT</button>
                      <button onClick={() => addStageElement('ramp')} className="mono btn" style={{ padding: '2px 6px', background: '#272238', color: '#f2e9db', border: 'none', borderRadius: 6, fontSize: 9, cursor: 'pointer', letterSpacing: '0.1em' }}>+ RAMPA</button>
                      <button onClick={() => addStageElement('stairs')} className="mono btn" style={{ padding: '2px 6px', background: '#272238', color: '#f2e9db', border: 'none', borderRadius: 6, fontSize: 9, cursor: 'pointer', letterSpacing: '0.1em' }}>+ ESCAL</button>
                    </div>
                  </div>
                  {stageElements.map((el) => (
                    <StageElementRow key={el.id} el={el}
                      selected={selected?.type === 'stage' && selected.id === el.id}
                      onSelect={() => setSelected({ type: 'stage', id: el.id })}
                      onUpdate={(patch) => updateStageElement(el.id, patch)}
                      onBeginEdit={pushHistory}
                      onRemove={() => removeStageElement(el.id)} />
                  ))}
                </div>
                <div>
                  <PanelHeader label="BAILARINES" count={dancers.length} onAdd={addDancer} />
                  <button onClick={() => { setFormationMode((m) => !m); if (formationMode) setFormationIds([]); }}
                    className="mono" style={{
                      marginTop: 6, width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6,
                      padding: '6px 8px', borderRadius: 8, fontSize: 9, letterSpacing: '0.1em', fontWeight: 700, cursor: 'pointer',
                      background: formationMode ? '#c084fc' : '#17141f', color: formationMode ? '#0a0910' : '#8a83a0',
                      border: '1px solid ' + (formationMode ? '#c084fc' : '#2a2440'),
                    }}
                    title="Movés varios bailarines juntos como un bloque, manteniendo la distancia entre ellos">
                    ⛶ {formationMode ? `MODO FORMACIÓN · ${formationIds.length} elegidos` : 'MODO FORMACIÓN (mover varios juntos)'}
                  </button>
                  <div style={{ marginTop: 8 }}>
                    {dancers.map((d) => {
                      const isSel = selected?.type === 'dancer' && selected.id === d.id;
                      const kfCount = keyframes.filter((k) => k.entityType === 'dancer' && k.entityId === d.id).length;
                      const inFormation = formationIds.includes(d.id);
                      return (
                        <div key={d.id} style={{ display: 'flex', alignItems: 'flex-start', gap: 4 }}>
                          {formationMode && (
                            <input type="checkbox" checked={inFormation} onClick={(e) => e.stopPropagation()}
                              onChange={() => setFormationIds((ids) => inFormation ? ids.filter((x) => x !== d.id) : [...ids, d.id])}
                              style={{ marginTop: 14, accentColor: '#c084fc', flexShrink: 0 }} />
                          )}
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <DancerRow d={d} selected={isSel} keyframeCount={kfCount}
                              onSelect={() => setSelected({ type: 'dancer', id: d.id })}
                              onRename={(name) => updateDancer(d.id, { name })}
                              onRoleToggle={() => updateDancer(d.id, { role: d.role === 'principal' ? 'secundario' : 'principal' })}
                              onSpeedChange={(v) => updateDancer(d.id, { defaultSpeed: v })}
                              onColorChange={(c) => updateDancer(d.id, { color: c })}
                              onBeginEdit={pushHistory}
                              onRemove={() => removeDancer(d.id)} />
                            {isSel && (
                              <>
                                <SyncPanel dancer={d} otherDancers={dancers.filter((x) => x.id !== d.id)}
                                  targetId={syncTarget[d.id] ?? null}
                                  onTargetChange={(id) => setSyncTarget((s) => ({ ...s, [d.id]: id }))}
                                  onAlign={() => alignDancerToReference(d.id, syncTarget[d.id])}
                                  onMatchSpeed={() => matchSpeedToReference(d.id, syncTarget[d.id])}
                                  onSnapToBeat={() => snapDancerToBeat(d.id)}
                                  bpm={bpm}
                                  mirrorPartnerId={mirrorPair[d.id] ?? null}
                                  mirrorAxisVal={mirrorAxis[d.id] || 'vertical'}
                                  onMirrorPartnerChange={(id) => setMirrorPartner(d.id, id)}
                                  onMirrorAxisChange={(axis) => setMirrorAxisFor(d.id, axis)}
                                  onMirrorEntirePath={() => mirrorEntirePath(d.id)} />
                                <div style={{ margin: '8px 0', padding: 10, background: '#14121f', border: '1px solid #1c1a28', borderRadius: 10 }}>
                                  <FacingPicker value={facings[d.id]} onChange={(deg) => setFacingNow(d.id, deg)} />
                                </div>
                                <SegmentList segments={selectedSegments} color={d.color} defaultSpeed={d.defaultSpeed}
                                  currentTime={currentTime}
                                  collapsed={collapsedSegments[d.id] ?? true}
                                  onToggleCollapsed={() => setCollapsedSegments((s) => ({ ...s, [d.id]: !(s[d.id] ?? true) }))}
                                  onSetDuration={(toId, dur) => setSegmentDuration(d.id, toId, dur)}
                                  onApplySpeed={() => applyDefaultSpeed(d.id)}
                                  onToggleEase={(toId) => toggleSegmentEase(d.id, toId)}
                                  onToggleCurve={(toId) => toggleSegmentCurve(d.id, toId)}
                                  onSetNote={setSegmentNote}
                                  onJumpTo={(t) => setCurrentTime(t)} />
                              </>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </>
            );

            const rightPanelContent = (
              <div className="lights-panel">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', rowGap: 6, columnGap: 8, marginBottom: 8 }}>
                  <div className="mono grad-text" style={{ fontSize: 10, letterSpacing: '0.2em', fontWeight: 700 }}>LUCES · {lights.length}</div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 3 }}>
                    <button onClick={() => addLight('spot')} className="mono btn" title="Foco spot"
                      style={{ padding: '2px 6px', background: '#272238', color: '#fff3bf', border: 'none', borderRadius: 6, fontSize: 9, cursor: 'pointer', letterSpacing: '0.1em' }}>+ SPOT</button>
                    <button onClick={() => addLight('flash')} className="mono btn" title="Flash / strobe"
                      style={{ padding: '2px 6px', background: '#272238', color: '#fff', border: 'none', borderRadius: 6, fontSize: 9, cursor: 'pointer', letterSpacing: '0.1em' }}>+ FLASH</button>
                    <button onClick={() => addLight('laser')} className="mono btn" title="Láser"
                      style={{ padding: '2px 6px', background: '#272238', color: '#ff5470', border: 'none', borderRadius: 6, fontSize: 9, cursor: 'pointer', letterSpacing: '0.1em' }}>+ LASER</button>
                  </div>
                </div>
                {lights.length === 0 && (
                  <EmptyHint text="Sin luces todavía. Agregá spots (focos que iluminan un punto), flashes (destellos coordinados con la música) o láseres (haces que se mueven)." />
                )}
                {lights.map((l) => {
                  const kf = l.type === 'flash' ? null : interp('light', l.id, currentTime);
                  const kfCount = keyframes.filter((k) => k.entityType === 'light' && k.entityId === l.id).length;
                  return (
                    <LightRow key={l.id} light={l} intensity={kf?.intensity ?? 100}
                      hasKeyframe={l.type === 'flash' ? kfCount > 0 : !!kf}
                      selected={selected?.type === 'light' && selected.id === l.id}
                      keyframeCount={kfCount}
                      onSelect={() => setSelected({ type: 'light', id: l.id })}
                      onUpdate={(patch) => updateLight(l.id, patch)}
                      onBeginEdit={pushHistory}
                      onIntensityChange={(v) => { if (kf) setKeyframe('light', l.id, kf.x, kf.y, { intensity: v }); }}
                      onRemove={() => removeLight(l.id)} />
                  );
                })}
              </div>
            );

            return (
            <>
              <div style={{ display: 'flex', flex: 1, minHeight: stageFocus ? 0 : 'min(320px, 48vh)', position: 'relative' }}>
                {compact && !stageFocus && (
                  <div style={{ position: 'absolute', top: 12, left: 12, right: 12, zIndex: 5, display: 'flex', justifyContent: 'space-between', pointerEvents: 'none' }}>
                    <button onClick={() => setOpenDrawer('left')} className="mono btn" style={{
                      pointerEvents: 'auto', display: 'flex', alignItems: 'center', gap: 6,
                      background: '#14121f', border: '1px solid #272238', color: '#f2e9db', padding: '8px 12px', borderRadius: 20, fontSize: 10, letterSpacing: '0.1em', fontWeight: 700, cursor: 'pointer',
                      boxShadow: '0 2px 10px rgba(0,0,0,0.4)',
                    }}>☰ {selected?.type === 'dancer' ? dancers.find((d) => d.id === selected.id)?.name || 'BAILARINES' : `ESCENARIO (${stageElements.length + dancers.length})`}</button>
                    <button onClick={() => setOpenDrawer('right')} className="mono btn" style={{
                      pointerEvents: 'auto', display: 'flex', alignItems: 'center', gap: 6,
                      background: '#14121f', border: '1px solid #272238', color: '#f2e9db', padding: '8px 12px', borderRadius: 20, fontSize: 10, letterSpacing: '0.1em', fontWeight: 700, cursor: 'pointer',
                      boxShadow: '0 2px 10px rgba(0,0,0,0.4)',
                    }}>💡 LUCES ({lights.length})</button>
                  </div>
                )}
                {(compact || stageFocus) ? (
                  <>
                    <MobileDrawer open={openDrawer === 'left'} onClose={() => setOpenDrawer(null)} title="ESCENARIO Y BAILARINES" side="left">
                      {leftPanelContent}
                    </MobileDrawer>
                    <MobileDrawer open={openDrawer === 'right'} onClose={() => setOpenDrawer(null)} title="LUCES" side="right">
                      {rightPanelContent}
                    </MobileDrawer>
                  </>
                ) : (
                  <aside style={{ width: 280, background: '#100e19', borderRight: '1px solid #272238', padding: '14px', overflowY: 'auto' }}>
                    {leftPanelContent}
                  </aside>
                )}

                {/* Center — stage */}
                <main className={stageFocus ? `stage-mode${playing ? ' is-playing' : ''}` : ''} style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: stageFocus ? 'center' : 'flex-start',
                  padding: stageFocus ? `${railTop}px ${isDesktop && inspectorOpen ? 280 : 20}px ${(dockH || 180) + 24}px 94px` : '20px',
                  background: stageFocus ? 'radial-gradient(ellipse at 50% 40%, #12101d, #08070c 70%)' : '#08070c', overflowY: 'auto', minHeight: 0, position: 'relative' }} ref={setMainEl}>
                  {!stageFocus && (
                    <div style={{ marginTop: compact ? 44 : 0, display: 'flex', flexWrap: 'wrap', justifyContent: 'center', alignItems: 'center', columnGap: 10, rowGap: 4, marginBottom: 6 }}>
                      <StageInfo selected={selected} currentTime={currentTime} keyframes={keyframes}
                        dancers={dancers} lights={lights} stageElements={stageElements} interp={interp} />
                      {viewMode === 'cenital' && (
                        <div className="classic-tools" style={{ display: 'flex', gap: 4 }}>
                          {[['lazo', '⬚ LAZO'], ['trazo', '〰 TRAZO']].map(([k, lab]) => (
                            <button key={k} onClick={() => setTool((t) => (t === k ? 'mover' : k))} className={`mono btn tool-${k}`} aria-pressed={tool === k}
                              style={{ background: tool === k ? 'linear-gradient(120deg, #7dd3fc, #c084fc, #f472b6)' : '#17141f', color: tool === k ? '#0a0910' : '#cfc7e0', border: '1px solid #2a2440', padding: '6px 10px', borderRadius: 14, fontSize: 10, fontWeight: 700, cursor: 'pointer' }}>{lab}</button>
                          ))}
                          <button onClick={() => setGridSnap((v) => !v)} className="mono btn tool-grilla" aria-pressed={gridSnap}
                            style={{ background: gridSnap ? 'rgba(94,234,212,0.12)' : '#17141f', color: gridSnap ? '#5eead4' : '#8a83a0', border: '1px solid #2a2440', padding: '6px 10px', borderRadius: 14, fontSize: 10, fontWeight: 700, cursor: 'pointer' }}>⊞ GRILLA</button>
                          {groupActive
                            ? <button onClick={clearGroup} className="mono btn" style={{ background: '#17141f', color: '#5eead4', border: '1px solid rgba(94,234,212,.5)', padding: '6px 10px', borderRadius: 14, fontSize: 10, fontWeight: 700, cursor: 'pointer' }}>👥 {formationIds.length} · ✕</button>
                            : <button onClick={selectAllDancers} className="mono btn" style={{ background: '#17141f', color: '#cfc7e0', border: '1px solid #2a2440', padding: '6px 10px', borderRadius: 14, fontSize: 10, fontWeight: 700, cursor: 'pointer' }}>👥 TODOS</button>}
                        </div>
                      )}
                      {crossings.length > 0 && (
                        <button onClick={() => jumpToCrossing(crossIdx)} className="mono btn cross-chip"
                          style={{ background: 'rgba(252,211,77,0.08)', color: '#fcd34d', border: '1px solid rgba(252,211,77,0.45)', padding: '5px 10px', borderRadius: 16, fontSize: 10, letterSpacing: '0.05em', fontWeight: 700, cursor: 'pointer' }}>
                          ⚠ {crossings.length} {crossings.length === 1 ? 'CRUCE' : 'CRUCES'} · {dancerName(crossings[crossIdx % crossings.length].a)} y {dancerName(crossings[crossIdx % crossings.length].b)} en {fmt(crossings[crossIdx % crossings.length].time)} · VER
                        </button>
                      )}
                    </div>
                  )}
                  <StageFrame width={STAGE_PX_WIDTH}>
                    {viewMode === 'cenital' ? (
                      <CenitalView svgRef={stageRef} gridCols={gridCols} gridRows={gridRows} pad={pad} maxHeight={STAGE_MAX_HEIGHT}
                        stageElements={stageElements} renderedDancers={renderedDancers}
                        renderedLights={renderedLights} lights={lights} keyframes={keyframes}
                        currentTime={currentTime} selected={selected} trail={trail}
                        entityColor={entityColor} flashOverlay={flashOverlay} onPoint={handleStagePoint}
                        recording={recording} onDragPoint={handleStageDrag} screens={screens}
                        allDancerTrails={allDancerTrails} onDragOrigin={handleDragLaserOrigin} onOriginDragStart={pushHistory}
                        onMoveStageElement={(id, x, y) => updateStageElement(id, { x, y })}
                        onResizeStageElement={(id, patch) => updateStageElement(id, patch)}
                        onBeginStageEdit={pushHistory}
                        onDragCurvePoint={setSegmentCurvePoint} onCurveDragStart={pushHistory}
                        nextGhosts={nextGhosts} previewSlots={previewSlots} facings={facings} crossNow={crossNow}
                        interactive={!presetSheet} tool={tool} groupIds={groupActive ? formationIds : []}
                        presetActive={!!presetSheet} presetSel={presetSheet?.sel ?? null} presetSelDancer={presetSheet?.selDancer ?? null} onPresetSlot={onPresetSlot} onPresetDancer={onPresetDancer}
                        onDancerTap={onDancerTap} onDancerDragStart={onDancerDragStart} onDancerDragMove={onDancerDragMove} onDancerDragEnd={onDancerDragEnd}
                        onLasso={onLasso} onPathDrawn={onPathDrawn}
                        onTrazoEmpty={() => showToast('〰 TRAZO: empezá a dibujar apoyando el dedo sobre un bailarín', 'info', null, null, 2600)} />
                    ) : viewMode === 'frontal' ? (
                      <FrontalView svgRef={stageRef} gridCols={gridCols} gridRows={gridRows} pad={pad} maxHeight={STAGE_MAX_HEIGHT}
                        stageElements={stageElements} renderedDancers={renderedDancers}
                        renderedLights={renderedLights} lights={lights}
                        flashOverlay={flashOverlay} selected={selected} screens={screens} />
                    ) : (
                      <FreeView gridCols={gridCols} gridRows={gridRows} maxHeight={STAGE_MAX_HEIGHT}
                        stageElements={stageElements} renderedDancers={renderedDancers}
                        renderedLights={renderedLights} lights={lights}
                        flashOverlay={flashOverlay} selected={selected} screens={screens}
                        azimuth={freeAzimuth} elevation={freeElevation} setAzimuth={setFreeAzimuth} setElevation={setFreeElevation}
                        onSelectStageElement={(id) => setSelected({ type: 'stage', id })}
                        onMoveStageElement={(id, x, y) => updateStageElement(id, { x, y })}
                        onBeginStageEdit={pushHistory} />
                    )}
                  </StageFrame>
                  <p className="mono" style={{ display: stageFocus || tightStage ? 'none' : 'block', fontSize: 10, color: recording ? '#ff6b6b' : (formationMode ? '#c084fc' : (selected ? '#8a83a0' : '#6f688a')), marginTop: 8, letterSpacing: '0.05em', textAlign: 'center' }}>
                    {tool === 'lazo' && !recording ? '⬚ LAZO · rodeá con el mouse o el dedo a los que querés mover juntos'
                      : tool === 'trazo' && !recording ? '〰 TRAZO · apoyá en un bailarín y dibujá su camino hasta su próxima marca'
                      : recording
                      ? `🔴 GRABANDO · mantené el mouse apretado y arrastrá sobre el escenario para trazar el recorrido en tiempo real`
                      : formationMode && formationIds.length > 0
                        ? `⛶ MODO FORMACIÓN · click en el escenario mueve a los ${formationIds.length} bailarines elegidos juntos en ${fmt(currentTime)}`
                        : formationMode
                          ? '⛶ MODO FORMACIÓN · tildá los bailarines que querés mover juntos en el panel izquierdo'
                          : viewMode === 'libre'
                            ? 'VISTA LIBRE · arrastrá el fondo para orbitar la cámara, o el cuerpo de una plataforma para moverla · bailarines y luces se editan desde arriba'
                            : viewMode === 'frontal'
                            ? 'VISTA DEL PÚBLICO · edición solo desde arriba'
                            : selected
                              ? selected.type === 'stage'
                                ? 'MODO ESCENARIO · arrastrá el cuerpo para moverla, o las manijas ⬜ para cambiar el tamaño'
                                : selected.type === 'light' && lights.find((l) => l.id === selected.id)?.type === 'flash'
                                  ? `MODO FLASH · click dispara flash en ${fmt(currentTime)}`
                                  : `MODO EDICIÓN · click marca posición en ${fmt(currentTime)} · o tocá GRABAR para trazar arrastrando`
                              : 'seleccioná algo del panel para editar'}
                    {!recording && tool === 'mover' && viewMode === 'cenital' ? ' · arrastrá a cualquier bailarín para moverlo' : ''}
                  </p>
                  {stageFocus && (() => {
                    const selD = selected?.type === 'dancer' ? dancers.find((d) => d.id === selected.id) : null;
                    const selTrack = selD ? (tracks[selD.id] || []) : [];
                    const nextK = selTrack.find((k) => k.time > currentTime + 0.05);
                    const selPos = selD ? interp('dancer', selD.id, currentTime) : null;
                    const countNow = (Math.floor(currentTime / beatSec) % 8) + 1;
                    const phraseNow = Math.floor(currentTime / beatSec / 8) + 1;
                    const railBtn = (key, glyph, label, onClick, active = false, color) => (
                      <button key={key} onClick={onClick} className="mono rail-btn" aria-label={label} aria-pressed={active} title={label}
                        style={{ width: 64, minHeight: 50, padding: '5px 2px', borderRadius: 14, border: 'none', cursor: 'pointer', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2,
                          background: active ? 'linear-gradient(120deg, #7dd3fc, #c084fc, #f472b6)' : 'transparent', color: active ? '#0a0910' : (color || '#f2e9db') }}>
                        <span style={{ fontSize: 18, lineHeight: 1 }}>{glyph}</span>
                        <span style={{ fontSize: 9.5, letterSpacing: '0.02em', fontWeight: 700, opacity: 0.95 }}>{label}</span>
                      </button>
                    );
                    return (
                      <>
                        {/* Barra superior flotante */}
                        <div ref={setTopEl} className="stage-topbar" style={{ position: 'absolute', top: 12, left: 12, right: 12, zIndex: 6, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', pointerEvents: 'none' }}>
                          <div style={{ ...GLASS, pointerEvents: 'auto', borderRadius: 24, padding: '9px 16px', display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
                            <span className="mono grad-text" style={{ fontSize: 11, letterSpacing: '0.25em', fontWeight: 700 }}>COREUS</span>
                            <span style={{ fontSize: 13, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 220 }}>{songName || 'Pieza sin título'}</span>
                          </div>
                          <div className="view-toggle" style={{ ...GLASS, pointerEvents: 'auto', borderRadius: 24, padding: 4, display: 'flex' }}>
                            {['cenital', 'frontal', 'libre'].map((v) => (
                              <button key={v} onClick={() => setViewMode(v)} className="mono"
                                style={{ background: viewMode === v ? 'linear-gradient(120deg, #7dd3fc, #c084fc, #f472b6)' : 'transparent', color: viewMode === v ? '#0a0910' : '#cfc7e0', border: 'none', padding: '8px 14px', borderRadius: 20, fontSize: 10, letterSpacing: '0.12em', cursor: 'pointer', fontWeight: 700 }}>
                                {v === 'cenital' ? 'ARRIBA' : v === 'frontal' ? 'PÚBLICO' : 'LIBRE'}
                              </button>
                            ))}
                          </div>
                          <div style={{ ...GLASS, pointerEvents: 'auto', borderRadius: 24, padding: '5px 6px 5px 14px', display: 'flex', alignItems: 'center', gap: 10 }}>
                            {crossings.length > 0 && (
                              <button onClick={() => jumpToCrossing(crossIdx)} className="mono cross-chip" title="Ir al próximo cruce"
                                style={{ background: 'rgba(252,211,77,0.10)', color: '#fcd34d', border: '1px solid rgba(252,211,77,0.45)', padding: '6px 10px', borderRadius: 16, fontSize: 10, fontWeight: 700, cursor: 'pointer' }}>
                                ⚠ {crossings.length} {crossings.length === 1 ? 'CRUCE' : 'CRUCES'}
                              </button>
                            )}
                            <label className="mono stage-song" title="Cargar la canción (MP3 o M4A)"
                              style={{ background: '#17141f', color: songName ? '#7dd3fc' : '#f2e9db', border: '1px solid #2a2440', padding: '8px 12px', borderRadius: 18, fontSize: 10, letterSpacing: '0.08em', cursor: 'pointer', fontWeight: 700, maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              🎵 {songName ? songName : 'CANCIÓN'}
                              <input type="file" accept="audio/*,.mp3,.m4a,.aac,.wav,.mp4" onChange={onAudioUpload} style={{ display: 'none' }} />
                            </label>
                            <span className="mono save-dot" title={saveStatus === 'error' ? 'Sin guardar' : 'Guardado'} aria-label={saveStatus === 'error' ? 'Sin guardar' : 'Guardado'} style={{ fontSize: saveStatus === 'error' ? 10 : 12, color: saveStatus === 'error' ? '#ff8787' : '#51cf66', letterSpacing: '0.1em' }}>{saveStatus === 'error' ? '⚠ SIN GUARDAR' : '●'}</span>
                            <button onClick={() => { enterStageMode(false); setOpenDrawer(null); }} className="mono btn stage-exit"
                              style={{ background: '#17141f', color: '#f2e9db', border: '1px solid #2a2440', padding: '8px 12px', borderRadius: 18, fontSize: 10, letterSpacing: '0.1em', cursor: 'pointer', fontWeight: 700 }}>⤡ SALIR</button>
                          </div>
                        </div>

                        {/* Herramientas a la izquierda */}
                        <div className="stage-rail" style={{ ...GLASS, position: 'absolute', left: 12, top: railTop, zIndex: 6, borderRadius: 22, padding: 4, display: 'flex', flexDirection: 'column', gap: 2, maxHeight: `calc(100% - ${railTop + (dockH || 180) + 24}px)`, overflowY: 'auto' }}>
                          {railBtn('elenco', '☰', 'ELENCO', () => { setOpenDrawer('left'); setMoreOpen(false); }, openDrawer === 'left')}
                          {railBtn('lazo', '⬚', 'LAZO', () => { setTool((t) => (t === 'lazo' ? 'mover' : 'lazo')); setPresetSheet(null); setMoreOpen(false); if (!isDesktop && tool !== 'lazo') setInspectorOpen(false); }, tool === 'lazo')}
                          {railBtn('trazo', '〰', 'TRAZO', () => { setTool((t) => (t === 'trazo' ? 'mover' : 'trazo')); setPresetSheet(null); setMoreOpen(false); if (!isDesktop && tool !== 'trazo') setInspectorOpen(false); }, tool === 'trazo')}
                          {railBtn('formas', '✦', 'FORMAS', () => { setMoreOpen(false); if (presetSheet) setPresetSheet(null); else openPresets(); }, !!presetSheet)}
                          {railBtn('undo', '↶', 'DESHACER', undo, false, history.length ? '#f2e9db' : '#57516c')}
                          {railBtn('redo', '↷', 'REHACER', redo, false, future.length ? '#f2e9db' : '#57516c')}
                          {railBtn('mas', '⋯', 'MÁS', () => setMoreOpen((v) => !v), moreOpen)}
                        </div>

                        {moreOpen && (
                          <div className="stage-more" style={{ ...GLASS, position: 'absolute', left: 88, top: railTop, zIndex: 85, borderRadius: 20, padding: 6, display: 'grid', gridTemplateColumns: 'repeat(3, 64px)', gap: 2, maxHeight: `calc(100% - ${railTop + (dockH || 180) + 24}px)`, overflowY: 'auto' }}>
                            {railBtn('iman', '◆', 'IMÁN', () => { setMagnet((v) => !v); setMoreOpen(false); }, magnet)}
                            {railBtn('grilla', '⊞', 'GRILLA', () => { setGridSnap((v) => !v); setMoreOpen(false); showToast(gridSnap ? 'Grilla libre: se mueve de a 10 cm' : 'Imán a la grilla: se pega cada 50 cm', 'info', null, null, 1800); }, gridSnap)}
                            {railBtn('fantasma', '◌', 'SIGUIENTE', () => { setShowNextGhost((v) => !v); setMoreOpen(false); }, showNextGhost)}
                            {railBtn('luces', '💡', 'LUCES', () => { hintOnce('luces', '💡 LUCES: sumá una luz, elegila y tocá el escenario para ubicarla en este momento, igual que a un bailarín.'); setOpenDrawer('right'); setMoreOpen(false); }, openDrawer === 'right')}
                            {railBtn('balance', '📊', 'BALANCE', () => { if (!showBalance) hintOnce('balance', '📊 BALANCE: el mapa muestra dónde estuvo más tiempo el elenco, y las barras quién queda adelante, al centro o atrás.'); setShowBalance((v) => !v); setPresetSheet(null); setMoreOpen(false); }, showBalance)}
                            {railBtn('tutorial', '🎓', 'TUTORIAL', () => { setMoreOpen(false); setGuidesOpen(true); })}
                          </div>
                        )}

                        {/* Aviso de la herramienta activa / grupo elegido */}
                        {(tool !== 'mover' || groupActive) && (
                          <div className="mono tool-chip" style={{ ...GLASS, position: 'absolute', top: railTop, left: '50%', transform: 'translateX(-50%)', zIndex: 7, borderRadius: 18, padding: '7px 8px 7px 14px', display: 'flex', alignItems: 'center', gap: 10, fontSize: 10.5, fontWeight: 700, color: tool === 'trazo' ? '#f472b6' : '#5eead4', maxWidth: 'min(520px, calc(100% - 380px))', minWidth: 220 }}>
                            <span style={{ flex: 1 }}>
                              {tool === 'lazo' ? '⬚ LAZO · rodeá con el dedo a los que querés mover juntos'
                                : tool === 'trazo' ? '〰 TRAZO · apoyá el dedo en un bailarín y dibujá su camino hasta su próxima marca'
                                : `👥 ${formationIds.length} elegidos · arrastrá a cualquiera y se mueven juntos`}
                            </span>
                            <button onClick={() => { if (tool !== 'mover') setTool('mover'); else clearGroup(); }} className="icon-btn" aria-label="Cerrar" style={{ fontSize: 14 }}>×</button>
                          </div>
                        )}

                        {/* Inspector del bailarín seleccionado */}
                        {inspectorOpen ? (
                          <div className="stage-inspector" style={{ ...GLASS, position: 'absolute', right: 12, top: railTop, zIndex: 6, width: 248, borderRadius: 20, padding: 14, display: 'grid', gap: 10, maxHeight: `calc(100% - ${railTop + (dockH || 180) + 24}px)`, overflowY: 'auto' }}>
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                              {selD ? (
                                <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                                  <span style={{ width: 16, height: 16, borderRadius: selD.role === 'principal' ? 3 : 8, background: selD.color, transform: selD.role === 'principal' ? 'rotate(45deg)' : 'none', flexShrink: 0 }} />
                                  <b style={{ fontSize: 15, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{selD.name}</b>
                                  {selD.role === 'principal' && <span className="mono" style={{ fontSize: 9.5, color: '#fcd34d', letterSpacing: '0.1em' }}>★ PRINCIPAL</span>}
                                </div>
                              ) : <b style={{ fontSize: 13, color: '#8a83a0' }}>{selected?.type === 'light' ? (lights.find((l) => l.id === selected.id)?.name || 'Luz') : 'Nada seleccionado'}</b>}
                              <button onClick={() => setInspectorOpen(false)} className="icon-btn" title="Ocultar panel" aria-label="Ocultar panel">▸</button>
                            </div>
                            {selD ? (
                              <>
                                <div className="mono" style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '6px 10px', fontSize: 10, color: '#8a83a0', letterSpacing: '0.08em' }}>
                                  <span>AHORA</span><b style={{ color: '#f2e9db', textAlign: 'right' }}>{selPos ? `${selPos.x.toFixed(1)} · ${selPos.y.toFixed(1)}` : '—'}</b>
                                  <span>PRÓXIMA</span><b style={{ color: '#f2e9db', textAlign: 'right' }}>{nextK ? `${countLabel(nextK.time).replace('frase ', 'fr ').replace(' · count ', '·c')} → ${nextK.x.toFixed(1)} · ${nextK.y.toFixed(1)}` : 'sin marcas'}</b>
                                </div>
                                {nextK && (
                                  <div style={{ display: 'flex', gap: 6 }}>
                                    <button onClick={() => toggleSegmentEase(selD.id, nextK.id)} className="mono ins-ease" style={{ flex: 1, padding: '8px 6px', borderRadius: 12, fontSize: 10, cursor: 'pointer', fontWeight: 700, background: nextK.ease === 'smooth' ? 'rgba(125,211,252,0.15)' : '#17141f', color: nextK.ease === 'smooth' ? '#7dd3fc' : '#8a83a0', border: '1px solid ' + (nextK.ease === 'smooth' ? 'rgba(125,211,252,.5)' : '#2a2440') }}>{nextK.ease === 'smooth' ? '〜 SUAVE' : '— LINEAL'}</button>
                                    <button onClick={() => toggleSegmentCurve(selD.id, nextK.id)} className="mono ins-curve" style={{ flex: 1, padding: '8px 6px', borderRadius: 12, fontSize: 10, cursor: 'pointer', fontWeight: 700, background: typeof nextK.curveX === 'number' ? 'rgba(192,132,252,0.15)' : '#17141f', color: typeof nextK.curveX === 'number' ? '#c084fc' : '#8a83a0', border: '1px solid ' + (typeof nextK.curveX === 'number' ? 'rgba(192,132,252,.5)' : '#2a2440') }}>{typeof nextK.curveX === 'number' ? '◜ CURVO' : '/ RECTO'}</button>
                                  </div>
                                )}
                                <button onClick={() => setInsFacing((v) => !v)} className="mono ins-section ins-facing" aria-expanded={insFacing}
                                  style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'transparent', border: 'none', borderTop: '1px solid #241f36', padding: '8px 0 0', color: '#8a83a0', fontSize: 10, letterSpacing: '0.1em', cursor: 'pointer', textAlign: 'left' }}>
                                  <span>MIRA HACIA · <b style={{ color: '#f2e9db' }}>{typeof facings[selD.id] === 'number' ? (FACING_LABEL[facings[selD.id]] || `${facings[selD.id]}°`) : 'sin definir'}</b></span><span>{insFacing ? '▾' : '▸'}</span>
                                </button>
                                {insFacing && <FacingPicker value={facings[selD.id]} onChange={(deg) => setFacingNow(selD.id, deg)} size={32} />}
                                <button onClick={() => setInsFine((v) => !v)} className="mono ins-section ins-fine" aria-expanded={insFine || (groupActive && formationIds.length > 1)}
                                  style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'transparent', border: 'none', borderTop: '1px solid #241f36', padding: '8px 0 0', color: '#8a83a0', fontSize: 10, letterSpacing: '0.1em', cursor: 'pointer', textAlign: 'left' }}>
                                  <span>{groupActive && formationIds.length > 1 ? 'ACOMODAR GRUPO' : 'ACOMODAR'} · <b style={{ color: '#f2e9db' }}>filas, espejo, 10 cm</b></span><span>{insFine || (groupActive && formationIds.length > 1) ? '▾' : '▸'}</span>
                                </button>
                                {(insFine || (groupActive && formationIds.length > 1)) && (
                                  <PrecisionPad onNudge={nudge} onArrange={arrangeGroup} groupCount={groupActive ? formationIds.length : 1}
                                    onSelectAll={selectAllDancers} onClearGroup={clearGroup}
                                    partnerOptions={dancers.filter((d) => d.id !== selD.id)} partnerId={mirrorPair[selD.id]} onPartner={(id) => setMirrorPartner(selD.id, id)} />
                                )}
                                <button onClick={deleteCurrentKeyframe} className="mono btn" style={{ background: '#2a1414', color: '#ff8787', border: '1px solid #4a2222', padding: '8px', borderRadius: 12, fontSize: 10, cursor: 'pointer', letterSpacing: '0.1em' }}>✕ BORRAR MARCA</button>
                                {deleteFeedback && <span className="mono" style={{ fontSize: 10, color: '#ff8787' }}>{deleteFeedback}</span>}
                              </>
                            ) : (
                              <p className="mono" style={{ fontSize: 10, color: '#6f688a', margin: 0 }}>Tocá ☰ ELENCO para elegir un bailarín.</p>
                            )}
                          </div>
                        ) : (
                          <button onClick={() => setInspectorOpen(true)} className="mono stage-inspector-pill"
                            style={{ ...GLASS, position: 'absolute', right: 12, top: railTop, zIndex: 6, borderRadius: 18, padding: '9px 14px', fontSize: 11, fontWeight: 700, color: '#f2e9db', cursor: 'pointer' }}>
                            ◂ {selD ? selD.name : 'DETALLE'}
                          </button>
                        )}

                        {/* Abajo: cuadros de formación + reproducción */}
                        <div ref={setDockEl} className="stage-dock" style={{ position: 'absolute', left: 12, right: 12, bottom: 12, zIndex: 6, display: 'flex', flexDirection: 'column', gap: 8 }}>
                        <div className="stage-formations" style={{ ...GLASS, borderRadius: 20, padding: 8 }}>
                          <FormationBar formations={formations} currentTime={currentTime} gridCols={gridCols} gridRows={gridRows}
                            onJump={jumpTo} onAdd={addFormation} onTransition={openTransition} onDelete={deleteFormation} showSeconds={timeUnit === 'seg'} />
                        </div>
                        <div className="stage-transport" style={{ ...GLASS, borderRadius: 26, padding: '10px 14px', display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                          <button onClick={togglePlay} aria-label={playing ? 'Pausa' : 'Reproducir'} title="Barra espaciadora" className="stage-play"
                            style={{ width: 54, height: 54, borderRadius: 27, border: 'none', cursor: 'pointer', fontSize: 18, fontWeight: 800, flexShrink: 0,
                              background: 'linear-gradient(120deg, #7dd3fc, #c084fc, #f472b6)', color: '#0a0910', boxShadow: '0 0 18px rgba(192,132,252,0.45)' }}>{playing ? '❚❚' : '▶'}</button>
                          <div style={{ minWidth: 92 }}>
                            <div className="mono" style={{ fontSize: 22, fontWeight: 700, lineHeight: 1.1 }}>{fmt(currentTime)}</div>
                            <div className="mono" style={{ fontSize: 10, color: '#8a83a0' }}>/ {fmt(duration)}</div>
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            <span className="mono grad-text stage-count" style={{ fontSize: 40, fontWeight: 800, lineHeight: 1 }}>{countNow}</span>
                            <span className="mono" style={{ fontSize: 9, color: '#8a83a0', lineHeight: 1.3, letterSpacing: '0.1em' }}>COUNT<br /><b style={{ color: '#f2e9db' }}>FRASE {phraseNow}</b></span>
                          </div>
                          <button onClick={toggleRecording}
                            disabled={!selected || selected.type === 'stage' || (selected.type === 'light' && lights.find((l) => l.id === selected.id)?.type === 'flash')}
                            className="mono rec-btn" title="Grabar: arrastrá sobre el escenario mientras corre el tiempo"
                            style={{ display: 'flex', alignItems: 'center', gap: 6, background: recording ? '#ff5470' : 'rgba(255,84,112,0.08)', color: recording ? '#fff' : '#ff6b81', border: '1px solid ' + (recording ? '#ff5470' : 'rgba(255,84,112,.4)'), padding: '10px 14px', borderRadius: 20, fontSize: 10, letterSpacing: '0.12em', fontWeight: 700, cursor: 'pointer', opacity: (!selected || selected.type === 'stage') ? 0.4 : 1 }}>
                            <span style={{ width: 9, height: 9, borderRadius: recording ? 2 : 5, background: recording ? '#fff' : '#ff6b81' }} />
                            {recording ? 'GRABANDO…' : 'GRABAR'}
                          </button>
                          <button onClick={deleteCurrentKeyframe} className="mono transport-delete" title="Borrar la marca del seleccionado más cercana a este momento"
                            style={{ display: 'flex', alignItems: 'center', gap: 6, background: 'rgba(255,135,135,0.08)', color: '#ff8787', border: '1px solid rgba(255,135,135,.4)', padding: '10px 14px', borderRadius: 20, fontSize: 10, letterSpacing: '0.12em', fontWeight: 700, cursor: 'pointer' }}>
                            ✕ MARCA
                          </button>
                          {timeUnit === 'counts' ? (
                            <CountBar duration={duration} currentTime={currentTime} beatSec={beatSec} playing={playing}
                              formations={formations} marks={selD ? selTrack.map((k) => k.time) : []} color={selD?.color || '#c084fc'}
                              onJump={(t) => { jumpTo(t); tourEvent('count'); }} />
                          ) : (
                            <MiniScrub duration={duration} currentTime={currentTime} magnet={magnet} snap={snapToBeat}
                              marks={selD ? selTrack.map((k) => k.time) : []} color={selD?.color || '#c084fc'}
                              formationTimes={formations.map((fo) => fo.time)} beatSec={beatSec}
                              onScrub={(t) => { setPlaying(false); setCurrentTime(t); }} />
                          )}
                          <button onClick={() => setTimeUnit(timeUnit === 'counts' ? 'seg' : 'counts')} className="mono time-unit" title="Cambiar entre counts y segundos"
                            style={{ padding: '8px 10px', borderRadius: 14, border: '1px solid #2a2440', background: '#17141f', color: '#cfc7e0', fontSize: 9.5, fontWeight: 800, cursor: 'pointer', letterSpacing: '0.08em' }}>
                            {timeUnit === 'counts' ? '1-8 ⇄ SEG' : 'SEG ⇄ 1-8'}
                          </button>
                        </div>
                        </div>
                      </>
                    );
                  })()}
                </main>

                {!compact && !stageFocus && (
                  <aside style={{ width: 280, background: '#100e19', borderLeft: '1px solid #272238', padding: '14px', overflowY: 'auto' }}>
                    {rightPanelContent}
                  </aside>
                )}
              </div>

              {/* Timeline */}
              {!stageFocus && (
              <div className="timeline-section" style={{ background: '#0a0910', borderTop: '1px solid #272238', padding: '10px 20px 14px', flexShrink: 1, minHeight: 120, overflowY: 'auto' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8, flexWrap: 'wrap' }}>
                  <button onClick={togglePlay}
                    style={{
                      width: 42, height: 42, borderRadius: 21,
                      background: playing ? '#c084fc' : '#272238',
                      color: playing ? '#0a0910' : '#c084fc',
                      border: 'none', cursor: 'pointer', fontSize: 14, fontWeight: 700,
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                      boxShadow: playing ? '0 0 12px rgba(244,185,66,0.5)' : 'none',
                    }} title="Barra espaciadora">
                    {playing ? '❚❚' : '▶'}
                  </button>
                  <button className="btn mono" onClick={() => { setPlaying(false); setRecording(false); setCurrentTime(0); }}
                    style={{ background: '#17141f', color: '#f2e9db', border: '1px solid #272238', padding: '8px 12px', borderRadius: 8, fontSize: 10, cursor: 'pointer', letterSpacing: '0.1em' }}>
                    ⏮ INICIO
                  </button>
                  <button onClick={toggleRecording}
                    disabled={!selected || selected.type === 'stage' || (selected.type === 'light' && lights.find((l) => l.id === selected.id)?.type === 'flash')}
                    className="mono"
                    title="Grabar: arrastrá al bailarín o luz sobre el escenario mientras corre el tiempo"
                    style={{
                      display: 'flex', alignItems: 'center', gap: 6,
                      background: recording ? '#ff5470' : '#17141f',
                      color: recording ? '#fff' : '#ff6b6b',
                      border: '1px solid ' + (recording ? '#ff5470' : '#4a2222'),
                      padding: '10px 14px', borderRadius: 21, fontSize: 10, letterSpacing: '0.12em', fontWeight: 700,
                      cursor: (!selected || selected.type === 'stage') ? 'not-allowed' : 'pointer',
                      opacity: (!selected || selected.type === 'stage') ? 0.4 : 1,
                      boxShadow: recording ? '0 0 14px rgba(255,77,77,0.6)' : 'none',
                    }}>
                    <span style={{ width: 9, height: 9, borderRadius: recording ? 2 : 5, background: recording ? '#fff' : '#ff6b6b' }} />
                    {recording ? 'GRABANDO…' : 'GRABAR'}
                  </button>
                  <label className="mono" style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 9, color: quantizeOnRecord ? '#7dd3fc' : '#6f688a', letterSpacing: '0.05em', cursor: 'pointer' }}
                    title="Al soltar la grabación, ajusta las marcas resultantes a la grilla de compás en vez de dejarlas en el instante exacto en que soltaste">
                    <input type="checkbox" checked={quantizeOnRecord} onChange={(e) => setQuantizeOnRecord(e.target.checked)} style={{ accentColor: '#7dd3fc' }} />
                    🎵 A compás
                  </label>
                  <div>
                    <div className="mono grad-text" style={{ fontSize: 22, fontWeight: 700, letterSpacing: '0.05em', lineHeight: 1 }}>{fmt(currentTime)}</div>
                    {showCounts && (
                      <div className="mono" style={{ fontSize: 10, color: '#7dd3fc', letterSpacing: '0.05em' }}>
                        Frase {Math.floor(currentTime / (60 / bpm) / 8) + 1} · Count {(Math.floor(currentTime / (60 / bpm)) % 8) + 1}
                      </div>
                    )}
                  </div>
                  <div className="mono" style={{ fontSize: 10, color: '#6f688a' }}>/ {fmt(duration)}</div>
                  <div style={{ flex: 1 }} />
                  {deleteFeedback && (
                    <span className="mono" style={{ fontSize: 10, color: '#ff8787', letterSpacing: '0.05em' }}>{deleteFeedback}</span>
                  )}
                  <button onClick={undo} disabled={history.length === 0} className="mono btn" title="Ctrl+Z"
                    style={{ background: '#17141f', color: history.length === 0 ? '#57516c' : '#f2e9db', border: '1px solid #272238', padding: '8px 12px', borderRadius: 8, fontSize: 10, cursor: history.length === 0 ? 'not-allowed' : 'pointer', letterSpacing: '0.1em' }}>
                    ↶ DESHACER {history.length > 0 ? `(${history.length})` : ''}
                  </button>
                  <button onClick={redo} disabled={future.length === 0} className="mono btn" title="Ctrl+Shift+Z"
                    style={{ background: '#17141f', color: future.length === 0 ? '#57516c' : '#f2e9db', border: '1px solid #272238', padding: '8px 12px', borderRadius: 8, fontSize: 10, cursor: future.length === 0 ? 'not-allowed' : 'pointer', letterSpacing: '0.1em' }}>
                    ↷ REHACER {future.length > 0 ? `(${future.length})` : ''}
                  </button>
                  {selected && selected.type !== 'stage' && (
                    <button onClick={deleteCurrentKeyframe} className="mono btn"
                      style={{ background: '#2a1414', color: '#ff8787', border: '1px solid #4a2222', padding: '7px 10px', borderRadius: 8, fontSize: 10, cursor: 'pointer', letterSpacing: '0.1em' }}>
                      ✕ BORRAR MARCA
                    </button>
                  )}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 14, marginBottom: 8, flexWrap: 'wrap' }}>
                  <label className="mono" style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 10, color: '#8a83a0', letterSpacing: '0.1em', cursor: 'pointer' }}>
                    <input type="checkbox" checked={showTrails} onChange={(e) => setShowTrails(e.target.checked)} style={{ accentColor: '#c084fc' }} />
                    CAMINO SELECCIONADO
                  </label>
                  <label className="mono" style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 10, color: '#8a83a0', letterSpacing: '0.1em', cursor: 'pointer' }}>
                    <input type="checkbox" checked={showAllTrails} onChange={(e) => setShowAllTrails(e.target.checked)} style={{ accentColor: '#7dd3fc' }} />
                    VER TODOS LOS CAMINOS
                  </label>
                  <label className="mono" style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 10, color: '#8a83a0', letterSpacing: '0.1em', cursor: 'pointer' }}>
                    <input type="checkbox" checked={showNextGhost} onChange={(e) => setShowNextGhost(e.target.checked)} style={{ accentColor: '#c084fc' }} />
                    VER SIGUIENTE
                  </label>
                  <div style={{ width: 1, height: 16, background: '#272238' }} />
                  <label className="mono" style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 10, color: '#8a83a0', letterSpacing: '0.1em', cursor: 'pointer' }}>
                    <input type="checkbox" checked={showCounts} onChange={(e) => setShowCounts(e.target.checked)} style={{ accentColor: '#7dd3fc' }} />
                    VER COUNTS
                  </label>
                  <label className="mono" title="Las marcas nuevas y el cursor se pegan al count más cercano" style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 10, color: magnet ? '#5eead4' : '#8a83a0', letterSpacing: '0.1em', cursor: 'pointer' }}>
                    <input type="checkbox" checked={magnet} onChange={(e) => setMagnet(e.target.checked)} style={{ accentColor: '#5eead4' }} />
                    ◆ IMÁN AL COUNT
                  </label>
                  {showCounts && (
                    <>
                      <span className="mono" style={{ fontSize: 9, color: '#8a83a0', letterSpacing: '0.1em' }}>BPM</span>
                      <NumInput min={40} max={220} value={bpm} onFocus={pushHistory} onCommit={(v) => setBpm(Math.round(v))} style={{ width: 50 }} />
                    </>
                  )}
                  <div style={{ width: 1, height: 16, background: '#272238' }} />
                  <button onClick={() => setLoopA(currentTime)} className="mono btn"
                    style={{ background: '#17141f', color: '#c084fc', border: '1px solid #2a2440', padding: '4px 8px', borderRadius: 8, fontSize: 9, cursor: 'pointer', letterSpacing: '0.1em', fontWeight: 700 }}
                    title="Marcar inicio del loop en el tiempo actual">
                    MARCAR A {loopA !== null ? `(${loopA.toFixed(1)}s)` : ''}
                  </button>
                  <button onClick={() => setLoopB(currentTime)} className="mono btn"
                    style={{ background: '#17141f', color: '#c084fc', border: '1px solid #2a2440', padding: '4px 8px', borderRadius: 8, fontSize: 9, cursor: 'pointer', letterSpacing: '0.1em', fontWeight: 700 }}
                    title="Marcar fin del loop en el tiempo actual">
                    MARCAR B {loopB !== null ? `(${loopB.toFixed(1)}s)` : ''}
                  </button>
                  <label className="mono" style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 10, color: (loopA !== null && loopB !== null) ? '#8a83a0' : '#57516c', letterSpacing: '0.1em', cursor: (loopA !== null && loopB !== null) ? 'pointer' : 'not-allowed' }}>
                    <input type="checkbox" checked={loopEnabled} disabled={loopA === null || loopB === null}
                      onChange={(e) => setLoopEnabled(e.target.checked)} style={{ accentColor: '#c084fc' }} />
                    🔁 LOOP A↔B
                  </label>
                  {(loopA !== null || loopB !== null) && (
                    <button onClick={() => { setLoopA(null); setLoopB(null); setLoopEnabled(false); }} className="icon-btn" title="Quitar marcas de loop" style={{ fontSize: 13 }}>×</button>
                  )}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6 }}>
                  <button onClick={() => setShowStrip((v) => !v)} className="mono btn strip-toggle" aria-expanded={showStrip}
                    style={{ background: 'transparent', color: '#8a83a0', border: 'none', padding: '4px 0', fontSize: 10, letterSpacing: '0.12em', cursor: 'pointer', fontWeight: 700 }}>
                    {showStrip ? '▾' : '▸'} FORMACIONES · {formations.length}
                  </button>
                </div>
                {showStrip && (
                  <div style={{ marginBottom: 8 }}>
                    <FormationBar formations={formations} currentTime={currentTime} gridCols={gridCols} gridRows={gridRows}
                      onJump={jumpTo} onAdd={addFormation} onTransition={openTransition} onDelete={deleteFormation} showSeconds={timeUnit === 'seg'} />
                  </div>
                )}
                {timeUnit === 'counts' && (
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 6 }}>
                    <CountBar duration={duration} currentTime={currentTime} beatSec={beatSec} playing={playing}
                      formations={formations} marks={selected?.type === 'dancer' ? (tracks[selected.id] || []).map((k) => k.time) : []}
                      color={selected?.type === 'dancer' ? (dancers.find((d) => d.id === selected.id)?.color || '#c084fc') : '#c084fc'} onJump={jumpTo} />
                  </div>
                )}
                <Timeline duration={duration} currentTime={currentTime}
                  onScrub={(t) => setCurrentTime(magnet ? snapToBeat(t) : Math.max(0, Math.min(duration, t)))}
                  dancers={dancers} lights={lights} keyframes={keyframes} selected={selected}
                  loopA={loopA} loopB={loopB} showCounts={showCounts || magnet} bpm={bpm} laneMax={vpHeight < 1100 ? 66 : 140}
                  onSelectKeyframe={(kf) => { setSelected({ type: kf.entityType, id: kf.entityId }); setCurrentTime(kf.time); }} />
              </div>
              )}
            </>
            );
          })()}
        </div>

        {/* Step footer with back/next */}
        {step < 3 && (
          <footer style={{ borderTop: '1px solid #272238', padding: '12px 20px', background: '#0a0910', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexShrink: 0 }}>
            <div style={{ display: 'flex', gap: 8 }}>
              {step > 1 && (
                <button onClick={() => setStep(step - 1)} className="mono btn"
                  style={{ background: '#17141f', color: '#f2e9db', border: '1px solid #272238', padding: '10px 16px', borderRadius: 8, fontSize: 11, cursor: 'pointer', letterSpacing: '0.15em', fontWeight: 600 }}>
                  ← {step === 2 ? 'ESCENARIO' : ''}
                </button>
              )}
              <button onClick={undo} disabled={history.length === 0} className="mono btn" title="Ctrl+Z"
                style={{ background: '#17141f', color: history.length === 0 ? '#57516c' : '#f2e9db', border: '1px solid #272238', padding: '10px 14px', borderRadius: 8, fontSize: 11, cursor: history.length === 0 ? 'not-allowed' : 'pointer', letterSpacing: '0.1em' }}>
                ↶ DESHACER
              </button>
              <button onClick={redo} disabled={future.length === 0} className="mono btn" title="Ctrl+Shift+Z"
                style={{ background: '#17141f', color: future.length === 0 ? '#57516c' : '#f2e9db', border: '1px solid #272238', padding: '10px 14px', borderRadius: 8, fontSize: 11, cursor: future.length === 0 ? 'not-allowed' : 'pointer', letterSpacing: '0.1em' }}>
                ↷ REHACER
              </button>
            </div>
            <div className="mono" style={{ fontSize: 10, color: '#6f688a', letterSpacing: '0.1em' }}>
              PASO {step} DE 3
            </div>
            <button onClick={() => setStep(step + 1)} className="primary-btn mono"
              style={{ background: '#c084fc', color: '#0a0910', border: 'none', padding: '10px 18px', borderRadius: 8, fontSize: 11, cursor: 'pointer', letterSpacing: '0.15em', fontWeight: 700 }}>
              {step === 1 ? 'SIGUIENTE: BAILARINES' : 'SIGUIENTE: MOVIMIENTOS'} →
            </button>
          </footer>
        )}
        {step === 3 && !stageFocus && (
          <footer style={{ borderTop: '1px solid #272238', padding: '8px 20px', background: '#0a0910', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexShrink: 0 }}>
            <button onClick={() => setStep(2)} className="mono btn"
              style={{ background: 'transparent', color: '#8a83a0', border: '1px solid #272238', padding: '6px 12px', borderRadius: 8, fontSize: 10, cursor: 'pointer', letterSpacing: '0.1em' }}>
              ← BAILARINES
            </button>
            <div className="mono" style={{ fontSize: 10, color: '#6f688a', letterSpacing: '0.1em' }}>
              {stageElements.length} plataformas · {dancers.length} bailarines · {lights.length} luces · {keyframes.length} marcas
            </div>
          </footer>
        )}

        {audioUrl && <audio ref={audioRef} src={audioUrl} preload="auto" playsInline onError={() => { audioFailedRef.current = true; showToast('Esta tablet no puede reproducir ese archivo. Probá con MP3 o M4A.', 'warn', null, null, 6000); }} />}
      </div>
      )}
    </>
  );
}

// ================ SUB-COMPONENTS ================

function Stepper({ step, setStep, stageCount, dancerCount }) {
  const steps = [
    { n: 1, label: 'Escenario', done: stageCount > 0 && step > 1 },
    { n: 2, label: 'Bailarines', done: dancerCount > 0 && step > 2 },
    { n: 3, label: 'Movimientos', done: false },
  ];
  return (
    <div className="stepper" style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
      {steps.map((s, i) => (
        <Fragment key={s.n}>
          {i > 0 && <div style={{ width: 20, height: 1, background: '#2a2440' }} />}
          <button onClick={() => setStep(s.n)} className="mono"
            style={{
              display: 'flex', alignItems: 'center', gap: 8,
              padding: '6px 12px', border: 'none', cursor: 'pointer',
              background: step === s.n ? 'linear-gradient(120deg, #7dd3fc, #c084fc, #f472b6)' : 'transparent',
              color: step === s.n ? '#170f22' : (s.done ? '#f2e9db' : '#6f688a'),
              borderRadius: 20, fontSize: 10, letterSpacing: '0.15em', fontWeight: 700,
              transition: 'all 120ms',
            }}>
            <span style={{
              width: 18, height: 18, borderRadius: 9,
              background: step === s.n ? '#0a0910' : (s.done ? '#c084fc' : '#272238'),
              color: step === s.n ? '#c084fc' : (s.done ? '#0a0910' : '#6f688a'),
              display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
              fontSize: 10, fontWeight: 700,
            }}>{s.done ? '✓' : s.n}</span>
            {s.label.toUpperCase()}
          </button>
        </Fragment>
      ))}
    </div>
  );
}

function IntroBanner({ title, text }) {
  return (
    <div className="intro-banner" style={{ background: 'linear-gradient(to right, #17131f, #0a0910)', borderBottom: '1px solid #2a2440', padding: '9px 24px', flexShrink: 0 }}>
      <div style={{ maxWidth: 1200, margin: '0 auto', display: 'flex', alignItems: 'baseline', gap: 12, flexWrap: 'wrap' }}>
        <span className="mono" style={{ fontSize: 11, color: '#c084fc', letterSpacing: '0.16em', fontWeight: 700 }}>{title.toUpperCase()}</span>
        <span style={{ fontSize: 13.5, color: '#cfc7e0', lineHeight: 1.4 }}>{text}</span>
      </div>
    </div>
  );
}

function ViewToggleInline({ viewMode, setViewMode }) {
  return (
    <div className="view-toggle" style={{ display: 'flex', border: '1px solid #272238', borderRadius: 20, overflow: 'hidden' }}>
      {['cenital', 'frontal', 'libre'].map((v) => (
        <button key={v} onClick={() => setViewMode(v)} className="mono"
          style={{
            background: viewMode === v ? 'linear-gradient(120deg, #7dd3fc, #c084fc, #f472b6)' : '#17141f',
            color: viewMode === v ? '#0a0910' : '#8a83a0',
            border: 'none', padding: '6px 14px', fontSize: 10, letterSpacing: '0.15em',
            cursor: 'pointer', fontWeight: 600,
          }}>
          {v === 'cenital' ? 'DESDE ARRIBA' : v === 'frontal' ? 'DESDE EL PÚBLICO' : 'VISTA LIBRE'}
        </button>
      ))}
    </div>
  );
}

function EmptyHint({ text }) {
  return (
    <div style={{ padding: '20px 12px', background: '#14121f', border: '1px dashed #241f30', borderRadius: 8, marginBottom: 10 }}>
      <p style={{ fontSize: 12, color: '#8a83a0', margin: 0, lineHeight: 1.5, textAlign: 'center' }}>{text}</p>
    </div>
  );
}

function TipBox({ title, text }) {
  return (
    <div style={{ padding: '10px 12px', background: '#150f22', border: '1px solid #2a2440', borderRadius: 8, marginTop: 12 }}>
      <div className="mono" style={{ fontSize: 10, color: '#c084fc', marginBottom: 4, letterSpacing: '0.1em', fontWeight: 700 }}>{title}</div>
      <p style={{ fontSize: 11, color: '#a89fc0', margin: 0, lineHeight: 1.5 }}>{text}</p>
    </div>
  );
}

function HelpPanel({ onClose }) {
  return (
    <div style={{ background: '#150f22', borderBottom: '1px solid #2a2440', padding: '14px 24px', flexShrink: 0, maxHeight: '72vh', overflowY: 'auto', WebkitOverflowScrolling: 'touch' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 20, maxWidth: 1400, margin: '0 auto' }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 24, flex: 1 }}>
          <div>
            <div className="mono" style={{ fontSize: 10, color: '#c084fc', letterSpacing: '0.15em', marginBottom: 6, fontWeight: 700 }}>SELECCIÓN Y EDICIÓN</div>
            <p style={{ fontSize: 11, color: '#a89fc0', margin: 0, lineHeight: 1.55 }}>Seleccioná algo del panel (bailarín, luz o plataforma). El click en el escenario ubica una marca en el tiempo actual, o mueve la plataforma. La vista <b>desde el público</b> es solo para revisar; se edita desde arriba.</p>
          </div>
          <div>
            <div className="mono" style={{ fontSize: 10, color: '#c084fc', letterSpacing: '0.15em', marginBottom: 6, fontWeight: 700 }}>PLAYBACK Y TIMELINE</div>
            <p style={{ fontSize: 11, color: '#a89fc0', margin: 0, lineHeight: 1.55 }}>Barra espaciadora reproduce/pausa. Arrastrá el timeline para hacer scrub. Los diamantes son las marcas de cada bailarín/luz — click en uno para saltar ahí. Los flashes disparan en su punto.</p>
          </div>
          <div>
            <div className="mono" style={{ fontSize: 10, color: '#c084fc', letterSpacing: '0.15em', marginBottom: 6, fontWeight: 700 }}>VELOCIDAD Y TRAYECTOS</div>
            <p style={{ fontSize: 11, color: '#a89fc0', margin: 0, lineHeight: 1.55 }}>Cada bailarín tiene una velocidad promedio (m/s). "Aplicar velocidad" recalcula todos los tiempos según esa velocidad, respetando las posiciones. Trayectos que exceden 3 m/s aparecen en rojo (físicamente exigente).</p>
          </div>
        </div>
        <button onClick={onClose} className="icon-btn" style={{ fontSize: 18 }}>×</button>
      </div>
    </div>
  );
}

// Marco de ANCHO FIJO para el escenario: nunca se agranda ni se achica con la ventana
// ni con cambios de layout alrededor. El alto lo define el viewBox propio de cada vista
// (cenital/frontal/libre tienen proporciones distintas), así nada se distorsiona.
// Si el ancho fijo no entra en pantalla, aparece scroll horizontal en vez de reescalar.
// Set de íconos propios del sistema de diseño (líneas finas, coherentes con el degradé de acento)
function StageIcon({ type, color = '#cfc7e0', size = 17 }) {
  if (type === 'ramp') return <svg width={size} height={size} viewBox="0 0 24 24" style={{ flexShrink: 0 }}><path d="M3 18 L21 18 L21 6 Z" fill="none" stroke={color} strokeWidth={2.2} /></svg>;
  if (type === 'stairs') return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ flexShrink: 0 }}>
      <rect x="3" y="15" width="5" height="6" fill="none" stroke={color} strokeWidth={2} />
      <rect x="9" y="9" width="5" height="12" fill="none" stroke={color} strokeWidth={2} />
      <rect x="15" y="3" width="5" height="18" fill="none" stroke={color} strokeWidth={2} />
    </svg>
  );
  return <svg width={size} height={size} viewBox="0 0 24 24" style={{ flexShrink: 0 }}><rect x="3" y="9" width="18" height="7" rx="1" fill="none" stroke={color} strokeWidth={2.2} /></svg>;
}
function LightIcon({ type, color, size = 17 }) {
  if (type === 'flash') return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ flexShrink: 0 }}>
      <line x1="12" y1="3" x2="12" y2="21" stroke={color} strokeWidth={2.1} />
      <line x1="3" y1="12" x2="21" y2="12" stroke={color} strokeWidth={2.1} />
    </svg>
  );
  if (type === 'laser') return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ flexShrink: 0 }}>
      <circle cx="4" cy="4" r="2" fill={color} />
      <line x1="5.5" y1="5.5" x2="20" y2="20" stroke={color} strokeWidth={2.1} />
    </svg>
  );
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ flexShrink: 0 }}>
      <circle cx="12" cy="14" r="5" fill="none" stroke={color} strokeWidth={2.1} />
      <line x1="12" y1="2" x2="12" y2="6" stroke={color} strokeWidth={2.1} />
    </svg>
  );
}

// Panel que en escritorio es una columna fija normal, y en mobile/tablet se convierte en un
// cajón deslizable a pantalla completa (o casi) sobre el escenario, con botón de cerrar.
// ================ DISEÑO 2026: componentes ================

const GLASS = {
  background: 'rgba(24, 20, 38, 0.86)',
  border: '1px solid rgba(255,255,255,0.13)',
  boxShadow: '0 14px 36px rgba(0,0,0,0.55), inset 0 1px 0 rgba(255,255,255,0.06)',
  backdropFilter: 'blur(14px) saturate(140%)',
  WebkitBackdropFilter: 'blur(14px) saturate(140%)',
};

// Hacia dónde mira: 0 = al público (abajo), 90 = derecha, 180 = fondo, 270 = izquierda.
const FACING_DIRS = [
  { deg: 225, g: '↖' }, { deg: 180, g: '↑' }, { deg: 135, g: '↗' },
  { deg: 270, g: '←' }, { deg: null, g: '·' }, { deg: 90, g: '→' },
  { deg: 315, g: '↙' }, { deg: 0, g: '↓' }, { deg: 45, g: '↘' },
];
const FACING_LABEL = { 0: 'al público', 45: 'diagonal derecha al público', 90: 'a la derecha', 135: 'diagonal derecha al fondo', 180: 'al fondo', 225: 'diagonal izquierda al fondo', 270: 'a la izquierda', 315: 'diagonal izquierda al público' };

function FacingPicker({ value, onChange, size = 34 }) {
  return (
    <div>
      <div className="mono" style={{ fontSize: 9, color: '#8a83a0', letterSpacing: '0.15em', marginBottom: 6 }}>
        HACIA DÓNDE MIRA {typeof value === 'number' ? <span style={{ color: '#7dd3fc' }}>· {FACING_LABEL[value] || `${value}°`}</span> : <span style={{ color: '#57516c' }}>· sin definir</span>}
      </div>
      <div role="group" aria-label="Hacia dónde mira" style={{ display: 'grid', gridTemplateColumns: `repeat(3, ${size}px)`, gap: 4 }}>
        {FACING_DIRS.map((f) => {
          const active = f.deg === null ? typeof value !== 'number' : value === f.deg;
          return (
            <button key={f.g} onClick={() => onChange(f.deg)} className="mono facing-btn"
              title={f.deg === null ? 'Sin dirección' : `Mira ${FACING_LABEL[f.deg]}`}
              aria-label={f.deg === null ? 'Sin dirección' : `Mira ${FACING_LABEL[f.deg]}`}
              style={{ width: size, height: size, minWidth: size, minHeight: size, borderRadius: 8, fontSize: 15, cursor: 'pointer', padding: 0,
                background: active ? 'linear-gradient(120deg, #7dd3fc, #c084fc, #f472b6)' : '#17141f',
                color: active ? '#0a0910' : '#cfc7e0', border: '1px solid ' + (active ? 'transparent' : '#2a2440'), fontWeight: 700 }}>
              {f.g}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function BalancePanel({ balance, dancers, gridCols, gridRows, onClose }) {
  const { heat, maxHeat, per, alerts } = balance;
  const color = (v) => {
    const r = maxHeat ? v / maxHeat : 0;
    if (r <= 0) return '#15121f';
    if (r < 0.25) return '#2e2350';
    if (r < 0.5) return '#5b3f8a';
    if (r < 0.75) return '#c084fc';
    return '#f472b6';
  };
  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <div>
          <div className="mono grad-text" style={{ fontSize: 11, letterSpacing: '0.15em', fontWeight: 700 }}>📊 BALANCE DEL ELENCO</div>
          <p className="mono" style={{ fontSize: 10, color: '#6f688a', margin: '4px 0 0' }}>Dónde pasa el tiempo cada bailarín en toda la pieza. Adelante = el tercio más cercano al público.</p>
        </div>
        <button onClick={onClose} className="icon-btn" title="Cerrar" style={{ fontSize: 18 }}>×</button>
      </div>
      <div className="balance-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 16, alignItems: 'start' }}>
        <div>
          <svg viewBox={`-0.2 -0.2 ${gridCols + 0.4} ${gridRows + 1.2}`} style={{ width: '100%', display: 'block' }} aria-label="Mapa de calor del escenario">
            {heat.map((row, y) => row.map((v, x) => (
              <rect key={`${x}-${y}`} x={x + 0.06} y={y + 0.06} width={0.88} height={0.88} rx={0.12} fill={color(v)} />
            )))}
            <text x={gridCols / 2} y={gridRows + 0.75} fontSize={0.42} fill="#7dd3fc" textAnchor="middle" className="mono" letterSpacing="0.1">▼ PÚBLICO</text>
          </svg>
          <div className="mono" style={{ display: 'flex', gap: 12, fontSize: 9, color: '#8a83a0', marginTop: 6, flexWrap: 'wrap' }}>
            <span><i style={{ display: 'inline-block', width: 10, height: 10, background: '#2e2350', borderRadius: 2, marginRight: 4 }} />poco</span>
            <span><i style={{ display: 'inline-block', width: 10, height: 10, background: '#c084fc', borderRadius: 2, marginRight: 4 }} />medio</span>
            <span><i style={{ display: 'inline-block', width: 10, height: 10, background: '#f472b6', borderRadius: 2, marginRight: 4 }} />mucho</span>
          </div>
        </div>
        <div style={{ display: 'grid', gap: 10 }}>
          <div className="mono" style={{ display: 'flex', gap: 12, fontSize: 9, color: '#8a83a0', flexWrap: 'wrap' }}>
            <span><i style={{ display: 'inline-block', width: 10, height: 10, background: '#7dd3fc', borderRadius: 2, marginRight: 4 }} />ADELANTE</span>
            <span><i style={{ display: 'inline-block', width: 10, height: 10, background: '#c084fc', borderRadius: 2, marginRight: 4 }} />MEDIO</span>
            <span><i style={{ display: 'inline-block', width: 10, height: 10, background: '#4a4364', borderRadius: 2, marginRight: 4 }} />ATRÁS</span>
          </div>
          {dancers.map((d) => {
            const p = per[d.id];
            if (!p || !p.samples) return (
              <div key={d.id} className="mono" style={{ fontSize: 10, color: '#57516c' }}>{d.name}: sin marcas</div>
            );
            return (
              <div key={d.id} className="balance-row" style={{ display: 'grid', gridTemplateColumns: '28px 1fr', gap: 8, alignItems: 'center' }}>
                <span style={{ width: 20, height: 20, borderRadius: d.role === 'principal' ? 4 : 10, background: d.color, transform: d.role === 'principal' ? 'rotate(45deg) scale(.85)' : 'none', display: 'inline-block' }} />
                <div>
                  <div style={{ display: 'flex', height: 14, borderRadius: 5, overflow: 'hidden', gap: 2 }}>
                    <div style={{ width: `${p.front * 100}%`, background: '#7dd3fc' }} />
                    <div style={{ width: `${p.middle * 100}%`, background: '#c084fc' }} />
                    <div style={{ width: `${p.back * 100}%`, background: '#4a4364' }} />
                  </div>
                  <div className="mono" style={{ fontSize: 9, color: '#8a83a0', marginTop: 3 }}>
                    {d.name} · {Math.round(p.front * 100)}% adelante · {Math.round(p.back * 100)}% atrás · {Math.round(p.center * 100)}% al centro
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {alerts.length === 0 && <span className="mono" style={{ fontSize: 10, color: '#5eead4' }}>✓ Sin desbalances marcados.</span>}
        {alerts.map((a, i) => (
          <span key={i} className="mono balance-alert" style={{ fontSize: 10, padding: '5px 10px', borderRadius: 14,
            color: a.type === 'warn' ? '#fcd34d' : '#5eead4', border: '1px solid ' + (a.type === 'warn' ? 'rgba(252,211,77,.4)' : 'rgba(94,234,212,.4)') }}>
            {a.type === 'warn' ? '⚠' : '✓'} {a.text}
          </span>
        ))}
      </div>
    </div>
  );
}

function PresetTile({ kind, name, n, active, onPick }) {
  const slots = presetSlots(kind, Math.max(n, 3), { cx: 8, cy: 5, spread: 1.6, rotationDeg: 0, openDeg: 70 });
  const minX = Math.min(...slots.map((p) => p.x)), maxX = Math.max(...slots.map((p) => p.x));
  const minY = Math.min(...slots.map((p) => p.y)), maxY = Math.max(...slots.map((p) => p.y));
  const w = Math.max(maxX - minX, 2), h = Math.max(maxY - minY, 1.5);
  return (
    <button onClick={onPick} className="preset-tile" aria-pressed={active} aria-label={`Formación ${name}`}
      style={{ padding: 8, borderRadius: 12, cursor: 'pointer', textAlign: 'left', minHeight: 92,
        background: active ? 'rgba(192,132,252,0.14)' : '#14121f', border: active ? '2px solid #c084fc' : '1px solid #272238' }}>
      <svg viewBox={`${minX - w * 0.15 - 0.5} ${minY - h * 0.2 - 0.5} ${w * 1.3 + 1} ${h * 1.4 + 1}`} style={{ width: '100%', height: 54, display: 'block' }}>
        {slots.map((p, i) => <circle key={i} cx={p.x} cy={p.y} r={0.38} fill={active ? DANCER_COLORS[i % DANCER_COLORS.length] : '#6f688a'} />)}
      </svg>
      <div style={{ fontSize: 13, fontWeight: 600, color: active ? '#f2e9db' : '#cfc7e0', marginTop: 4 }}>{name}</div>
    </button>
  );
}

function RangeRow({ id, label, value, display, min, max, step, onChange }) {
  return (
    <label htmlFor={id} style={{ display: 'grid', gap: 4 }}>
      <span className="mono" style={{ display: 'flex', justifyContent: 'space-between', fontSize: 9, color: '#8a83a0', letterSpacing: '0.15em' }}>
        <span>{label}</span><b style={{ color: '#f2e9db', letterSpacing: 0 }}>{display}</b>
      </span>
      <input id={id} type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} style={{ width: '100%', accentColor: '#c084fc' }} />
    </label>
  );
}

function PresetSheet({ sheet, setSheet, dancersCount, timeLabel, onApply, onClose, wide, dancers = [], mapping = {}, stats = null, onMode = () => {}, onAssign = () => {} }) {
  const mode = sheet.mode || 'auto';
  const segBtn = (active) => ({ flex: 1, padding: '10px 6px', borderRadius: 12, fontSize: 10.5, fontWeight: 800, letterSpacing: '0.06em', cursor: 'pointer', border: '1px solid ' + (active ? 'transparent' : '#2a2440'), background: active ? 'linear-gradient(120deg, #7dd3fc, #c084fc, #f472b6)' : '#17141f', color: active ? '#0a0910' : '#cfc7e0' });
  const style = wide
    ? { position: 'fixed', top: 0, right: 0, bottom: 0, width: 380, borderRadius: '22px 0 0 22px', paddingTop: 'max(18px, env(safe-area-inset-top))', paddingRight: 'max(18px, env(safe-area-inset-right))' }
    : { position: 'fixed', left: 0, right: 0, bottom: 0, maxHeight: '42vh', borderRadius: '22px 22px 0 0', paddingBottom: 'max(16px, env(safe-area-inset-bottom))' };
  return (
    <div className="preset-sheet" role="dialog" aria-label="Formaciones rápidas"
      style={{ ...style, ...GLASS, background: 'rgba(20,17,31,0.97)', zIndex: 90, padding: 18, overflowY: 'auto', display: 'grid', gap: 14, alignContent: 'start' }}>
      {!wide && <div style={{ width: 56, height: 5, borderRadius: 3, background: '#4a4364', justifySelf: 'center', marginTop: -6 }} />}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
        <div>
          <div className="mono grad-text" style={{ fontSize: 11, letterSpacing: '0.15em', fontWeight: 700 }}>✦ FORMACIONES RÁPIDAS</div>
          <div style={{ fontSize: 15, fontWeight: 700, marginTop: 4 }}>{dancersCount} bailarines · se aplica en {timeLabel}</div>
          <div className="mono" style={{ fontSize: 10, color: '#6f688a', marginTop: 4 }}>Tocá un lugar vacío del escenario para mover el centro. Lo punteado es dónde va a quedar cada uno.</div>
        </div>
        <button onClick={onClose} className="icon-btn" title="Cerrar" aria-label="Cerrar formaciones rápidas" style={{ fontSize: 18 }}>×</button>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8 }}>
        {FORMATION_PRESETS.map((p) => (
          <PresetTile key={p.id} kind={p.id} name={p.name} n={dancersCount} active={sheet.kind === p.id} onPick={() => setSheet({ ...sheet, kind: p.id })} />
        ))}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: sheet.kind === 'v' ? 'repeat(auto-fit, minmax(110px, 1fr))' : 'repeat(auto-fit, minmax(140px, 1fr))', gap: 14 }}>
        <RangeRow id="preset-spread" label="SEPARACIÓN" value={sheet.spread} display={`${sheet.spread.toFixed(1)} m`} min={0.6} max={2.5} step={0.1} onChange={(v) => setSheet({ ...sheet, spread: v })} />
        <RangeRow id="preset-rot" label="GIRO" value={sheet.rot} display={`${sheet.rot}°`} min={-90} max={90} step={5} onChange={(v) => setSheet({ ...sheet, rot: v })} />
        {sheet.kind === 'v' && <RangeRow id="preset-open" label="APERTURA" value={sheet.open} display={`${sheet.open}°`} min={20} max={140} step={5} onChange={(v) => setSheet({ ...sheet, open: v })} />}
      </div>
      <div className="preset-assign" style={{ display: 'grid', gap: 8 }}>
        <div className="mono" style={{ fontSize: 10, color: '#8a83a0', letterSpacing: '0.12em' }}>QUIÉN VA A CADA LUGAR</div>
        <div style={{ display: 'flex', gap: 6 }}>
          <button onClick={() => onMode('auto')} className="mono assign-auto" aria-pressed={mode === 'auto'} style={segBtn(mode === 'auto')}>🧲 AUTOMÁTICO</button>
          <button onClick={() => onMode('manual')} className="mono assign-manual" aria-pressed={mode === 'manual'} style={segBtn(mode === 'manual')}>✋ MANUAL</button>
        </div>
        <div className="mono" style={{ fontSize: 10, color: '#8a83a0', lineHeight: 1.45 }}>
          {mode === 'auto'
            ? 'Cada uno va al lugar que le queda más cerca: el menor recorrido para todos y sin cruces de más.'
            : 'Tocá un número de la figura en el escenario y después al bailarín que va ahí (o al revés). También lo podés elegir acá abajo.'}
        </div>
        {mode === 'auto' && (
          <label className="mono" style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 10.5, color: '#cfc7e0', cursor: 'pointer' }}>
            <input type="checkbox" className="assign-pin" checked={sheet.pin !== false} onChange={(e) => setSheet({ ...sheet, pin: e.target.checked })} style={{ width: 18, height: 18 }} />
            ★ El principal va en la punta o adelante al centro
          </label>
        )}
        {mode === 'manual' && (
          <div className="assign-list" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))', gap: 6 }}>
            {Object.keys(mapping).map(Number).sort((a, b) => a - b).map((slot) => {
              const who = dancers.find((d) => d.id === mapping[slot]);
              const selSlot = sheet.sel === slot;
              return (
                <label key={slot} className={`mono assign-row${selSlot ? ' is-sel' : ''}`} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 8px', borderRadius: 10, background: selSlot ? 'rgba(94,234,212,0.12)' : '#17141f', border: '1px solid ' + (selSlot ? '#5eead4' : '#2a2440'), fontSize: 10.5, color: '#cfc7e0' }}>
                  <b style={{ width: 20, color: selSlot ? '#5eead4' : '#f2e9db' }}>{slot + 1}</b>
                  <span style={{ width: 10, height: 10, borderRadius: 5, background: who?.color || '#57516c', flexShrink: 0 }} />
                  <select value={who ? who.id : ''} data-slot={slot} onChange={(e) => onAssign(slot, Number(e.target.value))}
                    style={{ flex: 1, minWidth: 0, background: '#0f0d18', color: '#f2e9db', border: '1px solid #2a2440', borderRadius: 8, padding: '5px 4px', fontSize: 13 }}>
                    {dancers.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                  </select>
                </label>
              );
            })}
          </div>
        )}
        {stats && (
          <div className="mono preset-stats" style={{ fontSize: 10, color: '#8a83a0' }}>
            Recorren <b style={{ color: '#f2e9db' }}>{stats.total.toFixed(1)} m</b> en total · el que más camina: <b style={{ color: '#f2e9db' }}>{stats.far.name} ({stats.far.d.toFixed(1)} m)</b>
          </div>
        )}
      </div>
      <button onClick={onApply} disabled={dancersCount === 0} className="mono grad-bg preset-apply"
        style={{ padding: '14px', border: 'none', borderRadius: 14, fontSize: 13, fontWeight: 800, letterSpacing: '0.12em', cursor: 'pointer', color: '#0a0910' }}>
        APLICAR “{FORMATION_PRESETS.find((p) => p.id === sheet.kind)?.name.toUpperCase()}” EN {timeLabel}
      </button>
    </div>
  );
}

// Barra de tiempo táctil del modo escenario: arrastrar con el dedo, marcas del seleccionado y formaciones.
function MiniScrub({ duration, currentTime, onScrub, marks = [], formationTimes = [], color = '#c084fc', magnet = false, snap = (t) => t, beatSec = 0.5 }) {
  const ref = useRef(null);
  const toTime = (clientX) => {
    const r = ref.current?.getBoundingClientRect();
    if (!r || r.width === 0) return currentTime;
    const t = Math.max(0, Math.min(duration, ((clientX - r.left) / r.width) * duration));
    // Si el dedo cae cerca de una marca (≤ 16 px), el tiempo se pega exactamente a esa marca
    let best = null, bestPx = 16;
    for (const m of marks) { const px = Math.abs(((m - t) / duration) * r.width); if (px <= bestPx) { bestPx = px; best = m; } }
    if (best !== null) return best;
    return magnet ? snap(t) : t;
  };
  const onPointerDown = (e) => {
    e.preventDefault();
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch (err) { /* nada */ }
    onScrub(toTime(e.clientX));
  };
  const onPointerMove = (e) => { if (e.buttons || e.pointerType === 'touch') { if (e.currentTarget.hasPointerCapture?.(e.pointerId)) onScrub(toTime(e.clientX)); } };
  const beats = magnet && duration / beatSec <= 400 ? Math.floor(duration / beatSec) : 0;
  return (
    <div ref={ref} className="mini-scrub" role="slider" aria-label="Línea de tiempo" aria-valuemin={0} aria-valuemax={Math.round(duration)} aria-valuenow={Math.round(currentTime)}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove}
      style={{ position: 'relative', flex: 1, minWidth: 200, height: 40, borderRadius: 12, background: 'rgba(10,9,16,0.7)', border: '1px solid rgba(255,255,255,0.08)', touchAction: 'none', cursor: 'pointer' }}>
      {Array.from({ length: beats + 1 }, (_, i) => (
        <div key={`b${i}`} style={{ position: 'absolute', left: `${((i * beatSec) / duration) * 100}%`, top: i % 8 === 0 ? 4 : 26, bottom: 4, width: 1, background: i % 8 === 0 ? '#7dd3fc' : '#2f2944' }} />
      ))}
      {formationTimes.map((t, i) => (
        <div key={`f${i}`} style={{ position: 'absolute', left: `${(t / duration) * 100}%`, top: 3, width: 2, height: 8, marginLeft: -1, background: '#5eead4', borderRadius: 1, opacity: 0.8 }} />
      ))}
      {marks.map((t, i) => (
        <div key={`m${i}`} style={{ position: 'absolute', left: `${(t / duration) * 100}%`, top: '50%', width: 10, height: 10, marginLeft: -5, marginTop: -5, transform: 'rotate(45deg)', background: color, borderRadius: 2 }} />
      ))}
      <div style={{ position: 'absolute', left: `${(currentTime / duration) * 100}%`, top: -5, bottom: -5, width: 3, marginLeft: -1.5, borderRadius: 2, background: '#c084fc', boxShadow: '0 0 8px rgba(192,132,252,0.8)' }} />
    </div>
  );
}

// Línea de tiempo en counts: frases de 8 tiempos con celdas grandes. Tocar un count = ir ahí.
// Las celdas se dibujan una sola vez (memo); el count actual se marca cambiando una clase, así
// no se reconstruyen cientos de casilleros en cada cuadro mientras suena la música (iPad).
const CountCells = React.memo(function CountCells({ total, fKey, mKey, color }) {
  const fAt = useMemo(() => { const m = {}; fKey.split(',').filter(Boolean).forEach((p) => { const [b, n] = p.split(':'); m[+b] = +n; }); return m; }, [fKey]);
  const marks = useMemo(() => new Set(mKey.split(',').filter(Boolean).map(Number)), [mKey]);
  const phrases = Math.ceil(total / 8);
  return Array.from({ length: phrases }, (_, p) => (
    <div key={p} className="count-phrase" style={{ flexShrink: 0 }}>
      <div className="mono" style={{ fontSize: 8.5, color: '#6f688a', letterSpacing: '0.12em', marginBottom: 2, paddingLeft: 2 }}>FRASE {p + 1}</div>
      <div style={{ display: 'flex', gap: 3 }}>
        {Array.from({ length: Math.min(8, total - p * 8) }, (_, c) => {
          const i = p * 8 + c;
          const fi = fAt[i];
          return (
            <div key={c} data-beat={i} role="option" aria-label={`Frase ${p + 1}, count ${c + 1}${fi ? `, formación ${fi}` : ''}`}
              className={`mono count-cell${fi ? ' has-formation' : ''}${c === 0 ? ' is-one' : ''}`}
              style={{ position: 'relative', width: 32, height: 36, borderRadius: 9, display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', userSelect: 'none',
                fontSize: c === 0 ? 13 : 11.5, fontWeight: c === 0 ? 800 : 600,
                background: fi ? 'rgba(94,234,212,0.12)' : (c === 0 ? '#1d1930' : '#141220'),
                color: c === 0 ? '#f2e9db' : '#8a83a0',
                border: fi ? '1.5px solid rgba(94,234,212,0.7)' : '1px solid #241f36' }}>
              {fi && <span className="cc-f" style={{ position: 'absolute', top: 1, left: 3, fontSize: 7.5, fontWeight: 800, color: '#5eead4' }}>F{fi}</span>}
              {c + 1}
              {marks.has(i) && <span className="cc-m" style={{ position: 'absolute', bottom: 2, left: '50%', width: 6, height: 6, marginLeft: -3, transform: 'rotate(45deg)', background: color, borderRadius: 1 }} />}
            </div>
          );
        })}
      </div>
    </div>
  ));
});

function CountBar({ duration, currentTime, beatSec, onJump, formations = [], marks = [], color = '#c084fc', playing = false }) {
  const ref = useRef(null);
  const total = Math.max(1, Math.min(4000, Math.ceil(duration / beatSec - 1e-6)));
  const curIdx = Math.max(0, Math.min(total - 1, Math.floor(currentTime / beatSec + 1e-6)));
  const fKey = formations.map((f) => `${Math.round(f.time / beatSec)}:${f.index}`).join(',');
  const mKey = marks.map((t) => Math.round(t / beatSec)).join(',');
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const prev = el.querySelector('.count-cell.is-current');
    const cell = el.querySelector(`[data-beat="${curIdx}"]`);
    if (prev && prev !== cell) { prev.classList.remove('is-current'); prev.setAttribute('aria-selected', 'false'); }
    if (!cell) return;
    cell.classList.add('is-current'); cell.setAttribute('aria-selected', 'true');
    const l = cell.offsetLeft, w = cell.offsetWidth;
    if (l < el.scrollLeft + 30 || l + w > el.scrollLeft + el.clientWidth - 30) {
      const left = Math.max(0, l - el.clientWidth / 3);
      if (el.scrollTo) el.scrollTo({ left, behavior: playing ? 'auto' : 'smooth' }); else el.scrollLeft = left;
    }
  }, [curIdx, playing, total, fKey, mKey]);
  const onClick = (e) => {
    const cell = e.target.closest && e.target.closest('[data-beat]');
    if (!cell) return;
    onJump(Number(cell.getAttribute('data-beat')) * beatSec);
  };
  return (
    <div ref={ref} className="count-bar" role="listbox" aria-label="Counts" onClick={onClick}
      style={{ position: 'relative', flex: 1, minWidth: 'min(100%, 360px)', display: 'flex', gap: 8, overflowX: 'auto', overflowY: 'hidden', padding: '2px 2px 4px', WebkitOverflowScrolling: 'touch', scrollbarWidth: 'thin' }}>
      <CountCells total={total} fKey={fKey} mKey={mKey} color={color} />
    </div>
  );
}

// Las tarjetas se redibujan solo si cambian las formaciones o cuál está activa (no en cada cuadro de la reproducción)
const FormationCards = React.memo(function FormationCards({ formations, gridCols, gridRows, sectionIdx, exact, showSeconds, jumpRef }) {
  return (
    <>
      {formations.map((f, i) => {
          const isExact = i === exact, inSection = i === sectionIdx;
          return (
            <Fragment key={f.index}>
              <button data-fidx={i} onClick={() => jumpRef.current(f.time)} className="mono formation-card" aria-label={`Formación ${f.index}`} aria-pressed={isExact}
                style={{ flexShrink: 0, width: 82, padding: 4, borderRadius: 11, cursor: 'pointer', textAlign: 'left',
                  background: isExact ? 'rgba(94,234,212,0.16)' : '#14121f', border: isExact ? '2px solid #5eead4' : (inSection ? '1.5px solid rgba(192,132,252,0.6)' : '1px solid #272238') }}>
                <svg viewBox={`-0.3 -0.3 ${gridCols + 0.6} ${gridRows + 0.6}`} style={{ width: '100%', height: 40, display: 'block', background: '#0f0d18', borderRadius: 6 }} preserveAspectRatio="xMidYMid meet">
                  {f.positions.map((p) => p.role === 'principal'
                    ? <rect key={p.id} x={p.x - 0.5} y={p.y - 0.5} width={1} height={1} fill={p.color} transform={`rotate(45 ${p.x} ${p.y})`} />
                    : <circle key={p.id} cx={p.x} cy={p.y} r={0.55} fill={p.color} />)}
                </svg>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 3, fontSize: 9.5 }}>
                  <b style={{ color: isExact ? '#5eead4' : '#f2e9db' }}>F{f.index}</b>
                  <span style={{ color: '#8a83a0' }}>{showSeconds ? fmt(f.time) : `${f.phrase}·${f.count}`}</span>
                </div>
              </button>
              {i < formations.length - 1 && (
                <span className="mono" style={{ flexShrink: 0, color: '#57516c', fontSize: 9, width: 26, textAlign: 'center', lineHeight: 1.2 }}>→<br />{f.transitionCounts}c</span>
              )}
            </Fragment>
          );
        })}
    </>
  );
});

// Cuadros de formación: tocar = ir a esa formación; + FORMACIÓN copia la actual 8 counts después.
function FormationBar({ formations, currentTime, gridCols, gridRows, onJump, onAdd, onTransition, onDelete, showSeconds = false }) {
  const ref = useRef(null);
  const jumpRef = useRef(onJump);
  jumpRef.current = onJump;
  let sectionIdx = -1;
  formations.forEach((f, i) => { if (f.time <= currentTime + 0.05) sectionIdx = i; });
  const exact = formations.findIndex((f) => Math.abs(f.time - currentTime) < 0.06);
  useEffect(() => {
    const el = ref.current;
    const card = el && el.querySelector(`[data-fidx="${sectionIdx}"]`);
    if (card && (card.offsetLeft < el.scrollLeft || card.offsetLeft + card.offsetWidth > el.scrollLeft + el.clientWidth)) el.scrollLeft = Math.max(0, card.offsetLeft - 20);
  }, [sectionIdx]);
  const ex = exact >= 0 ? formations[exact] : null;
  return (
    <div className="formation-bar" style={{ display: 'flex', alignItems: 'stretch', gap: 8, minWidth: 0 }}>
      <div ref={ref} style={{ position: 'relative', flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 4, overflowX: 'auto', WebkitOverflowScrolling: 'touch', paddingBottom: 2 }}>
        {formations.length === 0 && <span className="mono" style={{ fontSize: 10, color: '#6f688a' }}>Sin formaciones todavía: ubicá a los bailarines y tocá ＋ FORMACIÓN.</span>}
        <FormationCards formations={formations} gridCols={gridCols} gridRows={gridRows} sectionIdx={sectionIdx} exact={exact} showSeconds={showSeconds} jumpRef={jumpRef} />
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, flexShrink: 0 }}>
        <button onClick={onAdd} className="mono add-formation" title="Nueva formación: copia la actual y movés solo a los que cambian"
          style={{ flex: 1, minHeight: 34, padding: '6px 12px', borderRadius: 12, border: '1.5px solid #5eead4', background: 'rgba(94,234,212,0.10)', color: '#5eead4', fontSize: 10.5, fontWeight: 800, letterSpacing: '0.06em', cursor: 'pointer', whiteSpace: 'nowrap' }}>＋ FORMACIÓN</button>
        {ex && (
          <div style={{ display: 'flex', gap: 4 }}>
            {ex.index > 1 && <button onClick={onTransition} className="mono open-transition" title="Cómo llegan a esta formación"
              style={{ flex: 1, padding: '6px 8px', borderRadius: 10, border: '1px solid #2a2440', background: '#17141f', color: ex.index === 1 ? '#57516c' : '#c084fc', fontSize: 9.5, fontWeight: 800, cursor: ex.index === 1 ? 'default' : 'pointer', whiteSpace: 'nowrap' }}>⇄ TRANSICIÓN</button>}
            <button onClick={() => onDelete(ex)} className="mono delete-formation" aria-label={`Borrar formación ${ex.index}`} title="Borrar esta formación"
              style={{ padding: '6px 9px', borderRadius: 10, border: '1px solid #4a2222', background: '#2a1414', color: '#ff8787', fontSize: 10, fontWeight: 800, cursor: 'pointer' }}>✕</button>
          </div>
        )}
      </div>
    </div>
  );
}

function TransitionSheet({ info, sheet, setSheet, onApply, onAvoid, onPlay, onShift, onDelete, onClose, wide, label }) {
  const style = wide
    ? { position: 'fixed', top: 0, right: 0, bottom: 0, width: 380, borderRadius: '22px 0 0 22px', paddingTop: 'max(18px, env(safe-area-inset-top))', paddingRight: 'max(18px, env(safe-area-inset-right))' }
    : { position: 'fixed', left: 0, right: 0, bottom: 0, maxHeight: '62vh', borderRadius: '22px 22px 0 0', paddingBottom: 'max(16px, env(safe-area-inset-bottom))' };
  const modes = [
    { id: 'juntos', name: 'JUNTOS', hint: 'Todos salen y llegan a la vez' },
    { id: 'canon', name: 'CANON', hint: 'Uno detrás del otro, en el orden del elenco' },
    { id: 'ola', name: 'OLA', hint: 'De izquierda a derecha del escenario' },
  ];
  const counts = Math.min(sheet.counts, info.totalBeats);
  const btn = (active) => ({ flex: 1, padding: '10px 6px', borderRadius: 12, fontSize: 10.5, fontWeight: 800, letterSpacing: '0.08em', cursor: 'pointer', border: '1px solid ' + (active ? 'transparent' : '#2a2440'), background: active ? 'linear-gradient(120deg, #7dd3fc, #c084fc, #f472b6)' : '#17141f', color: active ? '#0a0910' : '#cfc7e0' });
  return (
    <div className="transition-sheet" role="dialog" aria-label="Transición"
      style={{ ...style, ...GLASS, background: 'rgba(20,17,31,0.97)', zIndex: 90, padding: 18, overflowY: 'auto', display: 'grid', gap: 14, alignContent: 'start' }}>
      {!wide && <div style={{ width: 56, height: 5, borderRadius: 3, background: '#4a4364', justifySelf: 'center', marginTop: -6 }} />}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
        <div>
          <div className="mono grad-text" style={{ fontSize: 11, letterSpacing: '0.15em', fontWeight: 700 }}>⇄ TRANSICIÓN F{info.prevF.index} → F{info.f.index}</div>
          <div style={{ fontSize: 15, fontWeight: 700, marginTop: 4 }}>{info.totalBeats} counts entre una y otra</div>
          <div className="mono" style={{ fontSize: 10, color: '#6f688a', marginTop: 4 }}>Llegan en {label(info.tB)}</div>
        </div>
        <button onClick={onClose} className="icon-btn" title="Cerrar" aria-label="Cerrar transición" style={{ fontSize: 18 }}>×</button>
      </div>
      <div className="trans-modes">
        <div style={{ display: 'flex', gap: 6 }}>
          {modes.map((m) => <button key={m.id} className={`mono trans-mode trans-${m.id}`} aria-pressed={sheet.mode === m.id} onClick={() => setSheet({ ...sheet, mode: m.id })} style={btn(sheet.mode === m.id)}>{m.name}</button>)}
        </div>
        <div className="mono" style={{ fontSize: 10, color: '#8a83a0', marginTop: 6 }}>{modes.find((m) => m.id === sheet.mode)?.hint}</div>
      </div>
      <RangeRow id="trans-counts" label="LLEGAN EN" value={counts} display={`${counts} ${counts === 1 ? 'count' : 'counts'}${counts === info.totalBeats ? ' (todo el tramo)' : ''}`} min={1} max={info.totalBeats} step={1} onChange={(v) => setSheet({ ...sheet, counts: v })} />
      {sheet.mode !== 'juntos' && (
        <RangeRow id="trans-stagger" label="ENTRE UNO Y OTRO" value={sheet.stagger} display={`${sheet.stagger} ${sheet.stagger === 1 ? 'count' : 'counts'}`} min={0.5} max={4} step={0.5} onChange={(v) => setSheet({ ...sheet, stagger: v })} />
      )}
      <label className="mono" style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 11, color: '#cfc7e0', cursor: 'pointer' }}>
        <input type="checkbox" checked={sheet.smooth} onChange={(e) => setSheet({ ...sheet, smooth: e.target.checked })} style={{ width: 20, height: 20 }} />
        〜 SUAVE (arrancan y frenan de a poco)
      </label>
      <button onClick={onApply} className="mono grad-bg trans-apply" style={{ padding: 14, border: 'none', borderRadius: 14, fontSize: 13, fontWeight: 800, letterSpacing: '0.12em', cursor: 'pointer', color: '#0a0910' }}>APLICAR TRANSICIÓN</button>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', padding: 10, borderRadius: 12, background: info.crossIn.length ? 'rgba(252,211,77,0.08)' : 'rgba(81,207,102,0.08)', border: '1px solid ' + (info.crossIn.length ? 'rgba(252,211,77,0.4)' : 'rgba(81,207,102,0.35)') }}>
        <span className="mono trans-cross" style={{ flex: 1, fontSize: 11, color: info.crossIn.length ? '#fcd34d' : '#51cf66', fontWeight: 700 }}>
          {info.crossIn.length ? `⚠ ${info.crossIn.length} ${info.crossIn.length === 1 ? 'choque' : 'choques'} en esta transición` : '✓ Sin choques en esta transición'}
        </span>
        {info.crossIn.length > 0 && <button onClick={onAvoid} className="mono trans-avoid" style={{ padding: '8px 10px', borderRadius: 10, border: 'none', background: '#fcd34d', color: '#0a0910', fontSize: 10, fontWeight: 800, cursor: 'pointer' }}>↝ EVITAR CHOQUES</button>}
      </div>
      <button onClick={onPlay} className="mono trans-play" style={{ padding: 12, borderRadius: 12, border: '1px solid #2a2440', background: '#17141f', color: '#f2e9db', fontSize: 11, fontWeight: 800, letterSpacing: '0.1em', cursor: 'pointer' }}>▶ VER LA TRANSICIÓN</button>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span className="mono" style={{ fontSize: 10, color: '#8a83a0', letterSpacing: '0.1em', flex: 1 }}>MOMENTO DE F{info.f.index}</span>
        <button onClick={() => onShift(-1)} className="mono trans-earlier" style={{ padding: '8px 10px', borderRadius: 10, border: '1px solid #2a2440', background: '#17141f', color: '#f2e9db', fontSize: 10, fontWeight: 800, cursor: 'pointer' }}>◀ 1 COUNT</button>
        <button onClick={() => onShift(1)} className="mono trans-later" style={{ padding: '8px 10px', borderRadius: 10, border: '1px solid #2a2440', background: '#17141f', color: '#f2e9db', fontSize: 10, fontWeight: 800, cursor: 'pointer' }}>1 COUNT ▶</button>
      </div>
      <button onClick={onDelete} className="mono" style={{ padding: 10, borderRadius: 12, border: '1px solid #4a2222', background: '#2a1414', color: '#ff8787', fontSize: 10, fontWeight: 800, letterSpacing: '0.1em', cursor: 'pointer' }}>✕ BORRAR FORMACIÓN {info.f.index}</button>
    </div>
  );
}

// Precisión: flechitas de 10 cm, alinear, repartir, espejar, pareja espejo.
function PrecisionPad({ onNudge, onArrange, groupCount, onSelectAll, onClearGroup, partnerOptions = [], partnerId, onPartner }) {
  const b = { padding: '8px 4px', borderRadius: 10, border: '1px solid #2a2440', background: '#17141f', color: '#f2e9db', fontSize: 11, fontWeight: 800, cursor: 'pointer', minWidth: 0 };
  return (
    <div className="precision-pad" style={{ display: 'grid', gap: 8 }}>
      <div className="mono" style={{ fontSize: 9.5, color: '#8a83a0', letterSpacing: '0.12em', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span>{groupCount > 1 ? `GRUPO · ${groupCount}` : 'AJUSTE FINO · 10 cm'}</span>
        {groupCount > 1
          ? <button onClick={onClearGroup} className="mono" style={{ ...b, padding: '4px 8px', fontSize: 9.5, color: '#ff8787' }}>✕ SOLTAR</button>
          : <button onClick={onSelectAll} className="mono select-all" style={{ ...b, padding: '4px 8px', fontSize: 9.5, color: '#5eead4' }}>👥 TODOS</button>}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 4 }}>
        <button onClick={() => onNudge(-0.1, 0)} aria-label="Mover 10 cm a la izquierda" className="nudge-left" style={b}>◀</button>
        <button onClick={() => onNudge(0, -0.1)} aria-label="Mover 10 cm al fondo" className="nudge-up" style={b}>▲</button>
        <button onClick={() => onNudge(0, 0.1)} aria-label="Mover 10 cm al público" className="nudge-down" style={b}>▼</button>
        <button onClick={() => onNudge(0.1, 0)} aria-label="Mover 10 cm a la derecha" className="nudge-right" style={b}>▶</button>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 4 }}>
        <button onClick={() => onArrange('alinH')} className="mono arr-alinH" style={b} title="Todos a la misma altura">─ EN FILA</button>
        <button onClick={() => onArrange('alinV')} className="mono arr-alinV" style={b} title="Todos en la misma columna">│ EN COLUMNA</button>
        <button onClick={() => onArrange('repH')} className="mono arr-repH" style={b} title="Misma distancia a lo ancho">↔ REPARTIR</button>
        <button onClick={() => onArrange('repV')} className="mono arr-repV" style={b} title="Misma distancia a lo hondo">↕ REPARTIR</button>
        <button onClick={() => onArrange('espejar')} className="mono arr-espejar" style={{ ...b, gridColumn: '1 / -1' }} title="Izquierda ↔ derecha">⇋ ESPEJAR IZQ ↔ DER</button>
      </div>
      {partnerOptions.length > 0 && groupCount <= 1 && (
        <label className="mono" style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 9.5, color: '#8a83a0', letterSpacing: '0.08em' }}>
          ESPEJO CON
          <select value={partnerId || ''} onChange={(e) => onPartner(e.target.value ? Number(e.target.value) : null)} className="partner-select"
            style={{ flex: 1, background: '#17141f', color: '#f2e9db', border: '1px solid #2a2440', borderRadius: 8, padding: '6px', fontSize: 12 }}>
            <option value="">— nadie —</option>
            {partnerOptions.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        </label>
      )}
    </div>
  );
}

// ===================== Tutorial guiado =====================
function useTargetRect(selector) {
  const [rect, setRect] = useState(null);
  useEffect(() => {
    if (!selector) { setRect(null); return undefined; }
    const find = () => {
      const els = [...document.querySelectorAll(selector)].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 2 && r.height > 2; });
      if (!els.length) { setRect((r) => (r ? null : r)); return; }
      const r = els[0].getBoundingClientRect();
      setRect((o) => (o && Math.abs(o.x - r.x) < 1 && Math.abs(o.y - r.y) < 1 && Math.abs(o.width - r.width) < 1 && Math.abs(o.height - r.height) < 1 ? o : { x: r.x, y: r.y, width: r.width, height: r.height }));
    };
    find();
    const id = setInterval(find, 250);
    window.addEventListener('resize', find);
    return () => { clearInterval(id); window.removeEventListener('resize', find); };
  }, [selector]);
  return rect;
}

function TourCoach({ step, index, total, onNext, onPrev, onSkip }) {
  const rect = useTargetRect(step.target);
  const cardRef = useRef(null);
  const [cardH, setCardH] = useState(200);
  useEffect(() => { if (cardRef.current) setCardH(cardRef.current.offsetHeight); });
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1000, vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const W = Math.min(340, vw - 24), P = 8, GAP = 14;
  let pos;
  if (!rect) pos = { left: (vw - W) / 2, top: Math.max(12, (vh - cardH) / 2) };
  else {
    const below = rect.y + rect.height + P + GAP, above = rect.y - P - GAP - cardH;
    const cx = Math.max(12, Math.min(vw - W - 12, rect.x + rect.width / 2 - W / 2));
    const sideTop = Math.max(12, Math.min(vh - cardH - 12, rect.y));
    const opts = {
      below: below + cardH <= vh - 12 ? { left: cx, top: below } : null,
      above: above >= 12 ? { left: cx, top: above } : null,
      right: rect.x + rect.width + P + GAP + W <= vw - 12 ? { left: rect.x + rect.width + P + GAP, top: sideTop } : null,
      left: rect.x - P - GAP - W >= 12 ? { left: rect.x - P - GAP - W, top: sideTop } : null,
    };
    const order = step.place === 'left' ? ['left', 'right', 'above', 'below'] : ['below', 'above', 'right', 'left'];
    pos = order.map((k) => opts[k]).find(Boolean) || { left: vw - W - 12, top: 12 }; // el objetivo ocupa casi toda la pantalla: la tarjeta va a una esquina
  }
  return (
    <>
      {rect ? (
        <div className="tour-spot" aria-hidden="true" style={{ position: 'fixed', left: rect.x - P, top: rect.y - P, width: rect.width + P * 2, height: rect.height + P * 2, borderRadius: 16, border: '2px solid #5eead4', boxShadow: '0 0 0 9999px rgba(5,4,10,0.58), 0 0 24px rgba(94,234,212,0.55)', pointerEvents: 'none', zIndex: 300, transition: 'all .25s ease' }} />
      ) : (
        <div aria-hidden="true" style={{ position: 'fixed', inset: 0, background: 'rgba(5,4,10,0.58)', pointerEvents: 'none', zIndex: 300 }} />
      )}
      <div ref={cardRef} className="tour-card" role="dialog" aria-label={step.title}
        style={{ position: 'fixed', left: pos.left, top: pos.top, width: W, zIndex: 301, background: 'rgba(22,19,34,0.98)', border: '1px solid rgba(94,234,212,0.45)', borderRadius: 18, padding: '16px 16px 12px', boxShadow: '0 18px 48px rgba(0,0,0,0.6)', color: '#f2e9db', transition: 'top .25s ease, left .25s ease' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
          <span className="mono" style={{ fontSize: 10, color: '#5eead4', letterSpacing: '0.14em', fontWeight: 700 }}>{index + 1} / {total}</span>
          <button onClick={onSkip} className="mono tour-skip" style={{ background: 'transparent', border: 'none', color: '#8a83a0', fontSize: 10.5, cursor: 'pointer', padding: 6 }}>Salir del tutorial</button>
        </div>
        <div style={{ height: 3, borderRadius: 2, background: '#272238', marginBottom: 12 }}><div style={{ width: `${((index + 1) / total) * 100}%`, height: '100%', borderRadius: 2, background: 'linear-gradient(90deg, #7dd3fc, #c084fc, #f472b6)' }} /></div>
        <div style={{ fontSize: 17, fontWeight: 700, marginBottom: 6 }}>{step.title}</div>
        <div style={{ fontSize: 14, lineHeight: 1.5, color: '#cfc7e0' }}>{step.text}</div>
        {step.wait && <div className="mono tour-try" style={{ marginTop: 10, fontSize: 11, color: '#5eead4', fontWeight: 700 }}>👆 Probalo ahora: sigue solo cuando lo hagas</div>}
        <div style={{ display: 'flex', gap: 8, marginTop: 14 }}>
          {index > 0 && <button onClick={onPrev} className="mono tour-prev" style={{ padding: '10px 14px', borderRadius: 12, border: '1px solid #2a2440', background: '#17141f', color: '#cfc7e0', fontSize: 11, fontWeight: 700, cursor: 'pointer' }}>◀</button>}
          <button onClick={onNext} className="mono tour-next" style={{ flex: 1, padding: '10px 14px', borderRadius: 12, border: 'none', background: step.wait ? '#17141f' : 'linear-gradient(120deg, #7dd3fc, #c084fc, #f472b6)', color: step.wait ? '#8a83a0' : '#0a0910', fontSize: 11.5, fontWeight: 800, letterSpacing: '0.06em', cursor: 'pointer' }}>
            {index === total - 1 ? 'TERMINAR' : step.wait ? 'SALTEAR ESTE PASO' : 'SIGUIENTE ▶'}
          </button>
        </div>
      </div>
    </>
  );
}

function WelcomeModal({ hasSaved, onTour, onDemo, onClose }) {
  const parts = [['1', 'Escenario', 'medidas y tarimas'], ['2', 'Bailarines', 'quiénes son y dónde arrancan'], ['3', 'Movimientos', 'formaciones al ritmo de la canción']];
  return (
    <div className="welcome" role="dialog" aria-label="Bienvenida" style={{ position: 'fixed', inset: 0, zIndex: 320, background: 'rgba(5,4,10,0.78)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <div style={{ width: 'min(460px, 100%)', background: '#14111f', border: '1px solid #2a2440', borderRadius: 24, padding: 26, boxShadow: '0 24px 64px rgba(0,0,0,0.6)', color: '#f2e9db' }}>
        <div className="mono grad-text" style={{ fontSize: 12, letterSpacing: '0.3em', fontWeight: 700 }}>COREUS</div>
        <div style={{ fontSize: 26, fontWeight: 700, margin: '8px 0 6px', lineHeight: 1.15 }}>{hasSaved ? 'Hay novedades' : 'Bienvenido'}</div>
        <div style={{ fontSize: 14.5, color: '#cfc7e0', lineHeight: 1.5 }}>{hasSaved ? 'Ahora la coreo se arma por formaciones: arrastrás a los bailarines y la app hace los traslados. Te lo mostramos en 2 minutos.' : 'Armá tu coreo en 3 pasos. Te mostramos cómo en 2 minutos, tocando la app de verdad.'}</div>
        <div style={{ display: 'grid', gap: 8, margin: '18px 0 20px' }}>
          {parts.map(([n, t, d]) => (
            <div key={n} style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <span className="mono" style={{ width: 28, height: 28, borderRadius: 14, display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#272238', color: '#c084fc', fontWeight: 700, fontSize: 12, flexShrink: 0 }}>{n}</span>
              <span style={{ fontSize: 14 }}><b>{t}</b> <span style={{ color: '#8a83a0' }}>· {d}</span></span>
            </div>
          ))}
        </div>
        <div style={{ display: 'grid', gap: 8 }}>
          <button onClick={onTour} className="mono grad-bg welcome-tour" style={{ padding: 15, border: 'none', borderRadius: 14, fontSize: 13, fontWeight: 800, letterSpacing: '0.1em', cursor: 'pointer', color: '#0a0910' }}>▶ HACER EL TUTORIAL</button>
          {!hasSaved && <button onClick={onDemo} className="mono welcome-demo" style={{ padding: 13, borderRadius: 14, border: '1px solid #2a2440', background: '#17141f', color: '#f2e9db', fontSize: 12, fontWeight: 700, letterSpacing: '0.06em', cursor: 'pointer' }}>VER UNA COREO DE EJEMPLO</button>}
          <button onClick={onClose} className="mono welcome-skip" style={{ padding: 11, borderRadius: 14, border: 'none', background: 'transparent', color: '#8a83a0', fontSize: 12, cursor: 'pointer' }}>{hasSaved ? 'Ahora no' : 'Empezar sin tutorial'}</button>
        </div>
        <div className="mono" style={{ fontSize: 10, color: '#6f688a', textAlign: 'center', marginTop: 10 }}>Lo podés volver a ver desde 🎓 TUTORIAL</div>
      </div>
    </div>
  );
}

function GuidesMenu({ guides, done, onPick, onClose }) {
  return (
    <div className="guides-menu" role="dialog" aria-label="Tutoriales" style={{ position: 'fixed', inset: 0, zIndex: 320, background: 'rgba(5,4,10,0.72)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <div style={{ width: 'min(560px, 100%)', maxHeight: '92vh', overflowY: 'auto', background: '#14111f', border: '1px solid #2a2440', borderRadius: 24, padding: 22, color: '#f2e9db' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
          <div>
            <div className="mono grad-text" style={{ fontSize: 11, letterSpacing: '0.2em', fontWeight: 700 }}>🎓 TUTORIAL</div>
            <div style={{ fontSize: 22, fontWeight: 700, margin: '6px 0 2px' }}>¿Qué querés aprender?</div>
            <div style={{ fontSize: 13.5, color: '#8a83a0' }}>Cada guía dura un minuto y se practica en la app. Al final podés volver a como estaba.</div>
          </div>
          <button onClick={onClose} className="icon-btn guides-close" aria-label="Cerrar" style={{ fontSize: 20 }}>×</button>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))', gap: 8, marginTop: 16 }}>
          {guides.map((g, i) => {
            const ok = done.includes(g.id);
            return (
              <button key={g.id} onClick={() => onPick(g.id)} className={`guide-item guide-${g.id}`}
                style={{ gridColumn: i === 0 ? '1 / -1' : undefined, display: 'flex', gap: 12, alignItems: 'center', textAlign: 'left', padding: '12px 14px', borderRadius: 14, cursor: 'pointer', color: '#f2e9db',
                  background: i === 0 ? 'linear-gradient(120deg, rgba(125,211,252,0.14), rgba(192,132,252,0.14), rgba(244,114,182,0.14))' : '#17141f', border: '1px solid ' + (ok ? 'rgba(81,207,102,0.45)' : '#2a2440') }}>
                <span style={{ width: 36, height: 36, borderRadius: 18, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#272238', fontSize: 16 }}>{g.icon}</span>
                <span style={{ flex: 1, minWidth: 0 }}>
                  <span style={{ display: 'block', fontSize: 14, fontWeight: 700 }}>{g.name}</span>
                  <span style={{ display: 'block', fontSize: 11.5, color: '#8a83a0', lineHeight: 1.35 }}>{g.desc} · {g.steps.length} pasos</span>
                </span>
                {ok && <span className="mono" aria-label="Hecha" style={{ color: '#51cf66', fontWeight: 800 }}>✓</span>}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function TourEnd({ onKeep, onRevert, onMore, guideName }) {
  return (
    <div className="tour-end" role="dialog" aria-label="Fin del tutorial" style={{ position: 'fixed', inset: 0, zIndex: 320, background: 'rgba(5,4,10,0.72)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <div style={{ width: 'min(420px, 100%)', background: '#14111f', border: '1px solid #2a2440', borderRadius: 24, padding: 24, color: '#f2e9db' }}>
        <div style={{ fontSize: 24, fontWeight: 700, marginBottom: 6 }}>¡Listo!</div>
        <div style={{ fontSize: 14.5, color: '#cfc7e0', lineHeight: 1.5 }}>Terminaste {guideName ? `“${guideName}”` : 'el tutorial'}. ¿Qué hacemos con lo que tocaste mientras practicabas?</div>
        <div style={{ display: 'grid', gap: 8, marginTop: 18 }}>
          <button onClick={onKeep} className="mono grad-bg tour-keep" style={{ padding: 14, border: 'none', borderRadius: 14, fontSize: 12.5, fontWeight: 800, letterSpacing: '0.08em', cursor: 'pointer', color: '#0a0910' }}>QUEDARME CON LO QUE HICE</button>
          <button onClick={onRevert} className="mono tour-revert" style={{ padding: 12, borderRadius: 14, border: '1px solid #2a2440', background: '#17141f', color: '#f2e9db', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>VOLVER A COMO ESTABA</button>
          <button onClick={onMore} className="mono tour-more" style={{ padding: 11, borderRadius: 14, border: 'none', background: 'transparent', color: '#5eead4', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>🎓 VER OTRA GUÍA</button>
        </div>
      </div>
    </div>
  );
}

function MobileDrawer({ open, onClose, side = 'left', title, children }) {
  if (!open) return null;
  return (
    <div style={{
      position: 'fixed', inset: 0, zIndex: 50, display: 'flex',
      justifyContent: side === 'left' ? 'flex-start' : 'flex-end',
    }}>
      <div onClick={onClose} style={{ position: 'absolute', inset: 0, background: 'rgba(5,4,9,0.7)' }} />
      <div style={{
        position: 'relative', width: 'min(88vw, 360px)', height: '100%', background: '#100e19',
        borderRight: side === 'left' ? '1px solid #272238' : 'none',
        borderLeft: side === 'right' ? '1px solid #272238' : 'none',
        display: 'flex', flexDirection: 'column', animation: 'slideIn 160ms ease-out',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 16px', borderBottom: '1px solid #272238', flexShrink: 0 }}>
          <span className="mono grad-text" style={{ fontSize: 12, fontWeight: 700, letterSpacing: '0.1em' }}>{title}</span>
          <button onClick={onClose} className="icon-btn" style={{ width: 32, height: 32, fontSize: 20 }}>×</button>
        </div>
        <div style={{ flex: 1, overflowY: 'auto', padding: 14 }}>{children}</div>
      </div>
    </div>
  );
}

// Lista de fechas de la bitácora, ordenada cronológicamente con cuenta regresiva. Se reutiliza
// tal cual en el modo Coreógrafo (con edición) y en el modo Bailarín (solo lectura, sin notas
// privadas — esas son "para mí mismo", no para el equipo).
function daysUntil(dateStr) {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const target = new Date(dateStr + 'T00:00:00');
  return Math.round((target - today) / 86400000);
}
function formatEventDate(dateStr) {
  const d = new Date(dateStr + 'T00:00:00');
  return d.toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long' });
}
function BitacoraEventList({ events, readOnly = false, onEdit, onDelete }) {
  const sorted = [...events].sort((a, b) => a.date.localeCompare(b.date));
  if (sorted.length === 0) {
    return <p className="mono" style={{ fontSize: 11, color: '#6f688a', textAlign: 'center', padding: '12px 0' }}>Sin fechas cargadas todavía.</p>;
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {sorted.map((ev) => {
        const days = daysUntil(ev.date);
        const isPast = days < 0;
        const isToday = days === 0;
        const isPresentacion = ev.type === 'presentacion';
        return (
          <div key={ev.id} style={{
            background: isPresentacion ? '#1a1013' : '#14121f',
            border: isToday ? '1px solid #f472b6' : isPresentacion ? '1px solid #4a2438' : '1px solid #1c1a28',
            borderRadius: 10, padding: '10px 12px', opacity: isPast ? 0.55 : 1,
          }}>
            <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 3, flexWrap: 'wrap' }}>
                  <span className="mono" style={{ fontSize: 9, padding: '2px 7px', borderRadius: 10, letterSpacing: '0.08em', fontWeight: 700, background: isPresentacion ? '#f472b6' : '#7dd3fc', color: '#170f22' }}>
                    {isPresentacion ? '🎭 PRESENTACIÓN' : '💃 ENSAYO'}
                  </span>
                  {!isPast && (
                    <span className="mono" style={{ fontSize: 9, color: isToday ? '#f472b6' : '#8a83a0', fontWeight: isToday ? 700 : 400 }}>
                      {isToday ? '¡HOY!' : days === 1 ? 'mañana' : `en ${days} días`}
                    </span>
                  )}
                </div>
                <div style={{ fontSize: 13, color: '#f2e9db', fontWeight: 600 }}>{ev.title || (isPresentacion ? 'Presentación' : 'Ensayo')}</div>
                <div className="mono" style={{ fontSize: 10, color: '#8a83a0', marginTop: 2, textTransform: 'capitalize' }}>
                  {formatEventDate(ev.date)}{ev.time ? ` · ${ev.time}` : ''}{ev.location ? ` · 📍 ${ev.location}` : ''}
                </div>
                {ev.notesForDancers && (
                  <div style={{ marginTop: 6, fontSize: 12, color: '#cfc7e0', background: '#0a0910', borderRadius: 6, padding: '6px 8px' }}>{ev.notesForDancers}</div>
                )}
                {!readOnly && ev.notesForSelf && (
                  <div className="mono" style={{ marginTop: 6, fontSize: 10, color: '#6f688a', fontStyle: 'italic' }}>🔒 {ev.notesForSelf}</div>
                )}
              </div>
              {!readOnly && (
                <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                  <button onClick={() => onEdit(ev)} className="icon-btn" title="Editar" style={{ fontSize: 14 }}>✎</button>
                  <button onClick={() => onDelete(ev.id)} className="icon-btn" title="Borrar">×</button>
                </div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function StageFrame({ width, children }) {
  return (
    <div style={{ width: '100%' }}>
      <div style={{ width, maxWidth: '100%', margin: '0 auto' }}>
        {children}
      </div>
    </div>
  );
}

function PanelHeader({ label, count, onAdd }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
      <div className="mono grad-text" style={{ fontSize: 10, letterSpacing: '0.2em', fontWeight: 700 }}>{label} · {count}</div>
      <button onClick={onAdd} className="btn" style={{ width: 22, height: 22, borderRadius: 11, background: '#272238', color: '#c084fc', border: 'none', cursor: 'pointer', fontSize: 14, lineHeight: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>+</button>
    </div>
  );
}

// Campo numérico "suelto" (sin etiqueta) que deja borrar y escribir libremente en tablet/celular.
// Aplica el valor mientras es válido y lo ajusta a min/max al salir del campo.
function NumInput({ value, onCommit, min, max, step, display = (v) => String(v), onFocus, className = 'mono num-input', style, title }) {
  const [text, setText] = useState(display(value));
  const [focused, setFocused] = useState(false);
  useEffect(() => { if (!focused) setText(display(value)); }, [value, focused]);
  const parse = (raw) => parseFloat(String(raw).replace(',', '.'));
  return (
    <input type="number" inputMode="decimal" min={min} max={max} step={step} title={title}
      value={focused ? text : display(value)}
      onFocus={(e) => { setFocused(true); setText(display(value)); if (onFocus) onFocus(e); }}
      onChange={(e) => {
        setText(e.target.value);
        const n = parse(e.target.value);
        if (isFinite(n) && (min === undefined || n >= min) && (max === undefined || n <= max)) onCommit(n);
      }}
      onBlur={() => {
        setFocused(false);
        let n = parse(text); if (!isFinite(n)) n = Number(value);
        if (min !== undefined && n < min) n = min;
        if (max !== undefined && n > max) n = max;
        onCommit(n); setText(display(n));
      }}
      className={className} style={style} />
  );
}

function NumField({ label, value, onChange, min, max, step, unit, onBeginEdit }) {
  // Texto local: permite borrar y escribir libremente; se aplica al valor válido y se ajusta al salir del campo.
  const [text, setText] = useState(String(value));
  const [focused, setFocused] = useState(false);
  useEffect(() => { if (!focused) setText(String(value)); }, [value, focused]);
  const commit = (raw) => {
    const n = parseFloat(String(raw).replace(',', '.'));
    if (!isFinite(n)) return;
    onChange(n);
  };
  return (
    <div>
      <div className="mono" style={{ fontSize: 9, color: '#8a83a0', marginBottom: 2, letterSpacing: '0.1em', display: 'flex', justifyContent: 'space-between' }}>
        <span>{label}</span>{unit && <span style={{ opacity: 0.6 }}>{unit}</span>}
      </div>
      <input type="number" inputMode="decimal" min={min} max={max} step={step}
        value={focused ? text : value}
        onFocus={(e) => { setFocused(true); setText(String(value)); if (onBeginEdit) onBeginEdit(); e.target.select && e.target.select(); }}
        onChange={(e) => { setText(e.target.value); commit(e.target.value); }}
        onBlur={() => {
          setFocused(false);
          const n = parseFloat(text);
          let v = isFinite(n) ? n : Number(value);
          if (min !== undefined && v < min) v = min;
          if (max !== undefined && v > max) v = max;
          onChange(v); setText(String(v));
        }}
        className="mono num-input" style={{ width: '100%' }} />
    </div>
  );
}

function StageElementRow({ el, selected, onSelect, onUpdate, onRemove, onBeginEdit = () => {} }) {
  const [editing, setEditing] = useState(false);
  const typeLabel = el.type === 'ramp' ? 'RAMPA' : el.type === 'stairs' ? 'ESCALERA' : 'PLATAFORMA';
  return (
    <div onClick={onSelect} style={{
      padding: '10px 12px', borderRadius: 10, marginBottom: 5,
      background: selected ? '#1c1730' : '#14121f',
      border: selected ? '1px solid #c084fc' : '1px solid #1c1a28', cursor: 'pointer',
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <StageIcon type={el.type} color="#c084fc" size={18} />
        {editing ? (
          <input autoFocus value={el.name}
            onFocus={onBeginEdit}
            onChange={(e) => onUpdate({ name: e.target.value })}
            onBlur={() => setEditing(false)}
            onKeyDown={(e) => e.key === 'Enter' && setEditing(false)}
            onClick={(e) => e.stopPropagation()}
            style={{ background: '#0a0910', border: '1px solid #2a2440', color: '#f2e9db', flex: 1, fontSize: 12, outline: 'none', padding: '2px 4px', borderRadius: 6 }} />
        ) : (
          <div onClick={onDoubleTap((e) => { e.stopPropagation(); setEditing(true); })} style={{ flex: 1, fontSize: 13, fontWeight: 500 }}>{el.name}</div>
        )}
        <span className="mono" style={{ fontSize: 9, color: '#8a83a0', letterSpacing: '0.1em' }}>{typeLabel}</span>
        <button onClick={(e) => { e.stopPropagation(); onRemove(); }} className="icon-btn" title="Eliminar">×</button>
      </div>
      {selected && (
        <div style={{ marginTop: 10, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }} onClick={(e) => e.stopPropagation()}>
          <NumField label="POSICIÓN X" value={el.x} min={0} max={30} step={0.5} unit="m" onBeginEdit={onBeginEdit} onChange={(v) => onUpdate({ x: v })} />
          <NumField label="POSICIÓN Y" value={el.y} min={0} max={20} step={0.5} unit="m" onBeginEdit={onBeginEdit} onChange={(v) => onUpdate({ y: v })} />
          <NumField label="ANCHO" value={el.w} min={0.5} max={20} step={0.5} unit="m" onBeginEdit={onBeginEdit} onChange={(v) => onUpdate({ w: v })} />
          <NumField label="FONDO" value={el.d} min={0.5} max={20} step={0.5} unit="m" onBeginEdit={onBeginEdit} onChange={(v) => onUpdate({ d: v })} />
          <NumField label="ALTURA" value={el.z} min={0} max={5} step={0.1} unit="m" onBeginEdit={onBeginEdit} onChange={(v) => onUpdate({ z: v })} />
          <div>
            <div className="mono" style={{ fontSize: 9, color: '#8a83a0', marginBottom: 2, letterSpacing: '0.1em', display: 'flex', justifyContent: 'space-between' }}>
              <span>ROTACIÓN</span><span style={{ opacity: 0.6 }}>{(el.rot || 0)}°</span>
            </div>
            <input type="range" min={0} max={359} step={1} value={el.rot || 0}
              onFocus={onBeginEdit}
              onChange={(e) => onUpdate({ rot: Number(e.target.value) })}
              style={{ width: '100%', accentColor: '#c084fc' }} />
          </div>
          {(el.type === 'ramp' || el.type === 'stairs') && (
            <div>
              <div className="mono" style={{ fontSize: 9, color: '#8a83a0', marginBottom: 2, letterSpacing: '0.1em' }}>SUBE HACIA (LOCAL)</div>
              <select value={el.dir} onFocus={onBeginEdit} onChange={(e) => onUpdate({ dir: e.target.value })} className="mono"
                style={{ width: '100%', background: '#0a0910', border: '1px solid #272238', color: '#f2e9db', padding: '3px 4px', fontSize: 11, borderRadius: 6 }}>
                <option value="N">Upstage (arriba)</option>
                <option value="S">Downstage (abajo)</option>
                <option value="E">Stage L (derecha)</option>
                <option value="W">Stage R (izquierda)</option>
              </select>
            </div>
          )}
          {el.type === 'stairs' && (
            <NumField label="PELDAÑOS" value={el.steps || 6} min={2} max={20} step={1} onBeginEdit={onBeginEdit} onChange={(v) => onUpdate({ steps: Math.max(2, Math.round(v)) })} />
          )}
        </div>
      )}
    </div>
  );
}

function DancerRow({ d, selected, keyframeCount, showConfig, onSelect, onRename, onRoleToggle, onSpeedChange, onColorChange, onRemove, onBeginEdit = () => {} }) {
  const [editing, setEditing] = useState(false);
  const expanded = selected || showConfig;
  return (
    <div onClick={onSelect} className="dancer-row" style={{
      padding: '10px 12px', borderRadius: 8, marginBottom: 4,
      background: selected ? '#1c1730' : (expanded ? '#14121f' : 'transparent'),
      border: selected ? `1px solid ${d.color}` : '1px solid ' + (expanded ? '#1c1a28' : 'transparent'), cursor: 'pointer',
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <div style={{
          width: 16, height: 16, borderRadius: d.role === 'principal' ? 4 : 8,
          background: `radial-gradient(circle at 30% 30%, ${d.color}, ${d.color}dd)`, flexShrink: 0,
          transform: d.role === 'principal' ? 'rotate(45deg)' : 'none',
          boxShadow: selected ? `0 0 6px ${d.color}` : 'none',
          border: d.role === 'principal' ? '1.5px solid #c084fc' : 'none',
        }} />
        {editing ? (
          <input autoFocus value={d.name}
            onFocus={onBeginEdit}
            onChange={(e) => onRename(e.target.value)}
            onBlur={() => setEditing(false)}
            onKeyDown={(e) => e.key === 'Enter' && setEditing(false)}
            onClick={(e) => e.stopPropagation()}
            style={{ background: '#0a0910', border: '1px solid #2a2440', color: '#f2e9db', flex: 1, fontSize: 13, outline: 'none', padding: '2px 4px', borderRadius: 6 }} />
        ) : (
          <div onClick={onDoubleTap((e) => { e.stopPropagation(); setEditing(true); })} style={{ flex: 1, fontSize: 13, fontWeight: 500 }}>{d.name}</div>
        )}
        <button onClick={(e) => { e.stopPropagation(); onBeginEdit(); onRoleToggle(); }} className="mono role-pill" title="Cambiar rol"
          style={{
            background: d.role === 'principal' ? '#3a2f14' : '#1c1a28',
            color: d.role === 'principal' ? '#c084fc' : '#8a83a0',
            border: 'none', cursor: 'pointer',
          }}>
          {d.role === 'principal' ? '★ PRIN' : 'SEC'}
        </button>
        {keyframeCount > 0 && <div className="mono" style={{ fontSize: 10, color: '#6f688a', minWidth: 14, textAlign: 'right' }} title="Cantidad de marcas">{keyframeCount}</div>}
        <button onClick={(e) => { e.stopPropagation(); onRemove(); }} className="icon-btn" title="Eliminar">×</button>
      </div>
      {expanded && (
        <div style={{ marginTop: 10, display: 'grid', gridTemplateColumns: 'auto 1fr', gap: 8, alignItems: 'center' }} onClick={(e) => e.stopPropagation()}>
          <div className="mono" style={{ fontSize: 9, color: '#8a83a0', letterSpacing: '0.1em' }}>COLOR</div>
          <input type="color" value={d.color} onFocus={onBeginEdit} onChange={(e) => onColorChange(e.target.value)}
            style={{ width: 40, height: 22, border: 'none', background: 'transparent', padding: 0, cursor: 'pointer' }} />
          <div className="mono" style={{ fontSize: 9, color: '#8a83a0', letterSpacing: '0.1em' }}>VELOCIDAD</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <input type="range" min={0.2} max={3.5} step={0.1} value={d.defaultSpeed || 1.5}
              onFocus={onBeginEdit}
              onChange={(e) => onSpeedChange(Number(e.target.value))}
              style={{ flex: 1, accentColor: d.color }} />
            <NumInput min={0.1} max={5} step={0.1} value={d.defaultSpeed || 1.5} display={(v) => Number(v).toFixed(1)}
              onFocus={onBeginEdit} onCommit={(v) => onSpeedChange(v)} style={{ width: 48 }} />
            <span className="mono" style={{ fontSize: 9, color: '#6f688a' }}>m/s</span>
          </div>
        </div>
      )}
    </div>
  );
}

function SegmentList({ segments, color, defaultSpeed, currentTime, collapsed, onToggleCollapsed, onSetDuration, onApplySpeed, onJumpTo, onToggleEase, onToggleCurve, onSetNote }) {
  const hasSegs = segments.length > 0;
  const activeSeg = segments.find((s) => currentTime >= s.fromTime && currentTime <= s.toTime);
  return (
    <div style={{ background: '#0a0910', border: '1px solid #1c1a28', borderTop: 'none', borderRadius: '0 0 3px 3px', marginTop: -3, marginBottom: 8, overflow: 'hidden' }}>
      <div onClick={onToggleCollapsed} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '8px 10px', cursor: 'pointer' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span className="mono" style={{ fontSize: 10, color: '#8a83a0', transform: collapsed ? 'rotate(-90deg)' : 'none', display: 'inline-block', transition: 'transform 120ms' }}>▾</span>
          <span className="mono" style={{ fontSize: 9, color: '#8a83a0', letterSpacing: '0.15em' }}>TRAYECTOS · {segments.length}</span>
          {collapsed && activeSeg && (
            <span className="mono" style={{ fontSize: 9, color: color, letterSpacing: '0.05em' }}>
              · ahora: {activeSeg.fromTime.toFixed(1)}s→{activeSeg.toTime.toFixed(1)}s
            </span>
          )}
        </div>
        {hasSegs && (
          <button onClick={(e) => { e.stopPropagation(); onApplySpeed(); }} className="mono btn"
            style={{ padding: '3px 6px', background: '#272238', color: '#c084fc', border: '1px solid #2a2440', borderRadius: 6, fontSize: 9, cursor: 'pointer', letterSpacing: '0.1em', fontWeight: 700 }}
            title={`Recalcula duraciones según ${defaultSpeed} m/s`}>
            APLICAR {defaultSpeed.toFixed(1)}m/s
          </button>
        )}
      </div>
      {!collapsed && (
        <div style={{ padding: '0 10px 8px', maxHeight: 260, overflowY: 'auto' }}>
          {!hasSegs && (
            <p className="mono" style={{ fontSize: 10, color: '#6f688a', margin: '4px 0', lineHeight: 1.4 }}>
              Sin trayectos aún. Cambiá el tiempo en el timeline y tocá el escenario para marcar la próxima posición.
            </p>
          )}
          {segments.map((s) => {
            const active = currentTime >= s.fromTime && currentTime <= s.toTime;
            const fast = s.speed > 3;
            const slow = s.speed < 0.15 && s.distance > 0.1;
            const smooth = s.ease === 'smooth';
            return (
              <div key={s.toId} style={{
                marginBottom: 3, borderRadius: 6,
                background: s.heightJump > 0 ? '#241414' : (active ? '#1c1730' : 'transparent'),
                borderLeft: s.heightJump > 0 ? '2px solid #ff6b6b' : (active ? `2px solid ${color}` : '2px solid transparent'),
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '4px 5px' }}>
                  {s.heightJump > 0 && (
                    <span title={`Este tramo sube ${s.heightJump.toFixed(1)}m de golpe — sin rampa/escalera ahí, el personaje se "teletransporta" en vez de subir. Agregá una rampa o escalera que cubra ese recorrido.`} style={{ fontSize: 11 }}>⚠</span>
                  )}
                  <div className="mono" onClick={() => onJumpTo(s.fromTime)} style={{ fontSize: 10, color: '#8a83a0', cursor: 'pointer', minWidth: 34 }}>{s.fromTime.toFixed(1)}s</div>
                  <div style={{ color: '#6f688a', fontSize: 10 }}>→</div>
                  <div className="mono" onClick={() => onJumpTo(s.toTime)} style={{ fontSize: 10, color: '#8a83a0', cursor: 'pointer', minWidth: 34 }}>{s.toTime.toFixed(1)}s</div>
                  <NumInput min={0.1} max={600} step={0.1} value={s.duration} display={(v) => Number(v).toFixed(1)}
                    onCommit={(v) => onSetDuration(s.toId, v)} style={{ width: 46 }} title="Duración del trayecto (s)" />
                  <button onClick={() => onToggleEase(s.toId)} className="mono"
                    title={smooth ? 'Suave (ease in/out) — click para volver a lineal' : 'Lineal (velocidad constante) — click para suavizar'}
                    style={{ fontSize: 9, padding: '2px 5px', borderRadius: 6, border: 'none', cursor: 'pointer', letterSpacing: '0.05em', background: smooth ? '#1a2e3a' : '#1c1a28', color: smooth ? '#7dd3fc' : '#6f688a' }}>
                    {smooth ? '〜 suave' : '— lineal'}
                  </button>
                  <button onClick={() => onToggleCurve(s.toId)} className="mono"
                    title={s.curve ? 'Curvo (arco) — click para volver a recto. Arrastrá el punto violeta en el escenario para ajustar el arco.' : 'Recto — click para convertir en curva (arco)'}
                    style={{ fontSize: 9, padding: '2px 5px', borderRadius: 6, border: 'none', cursor: 'pointer', letterSpacing: '0.05em', background: s.curve ? '#2e1a3a' : '#1c1a28', color: s.curve ? '#f472b6' : '#6f688a' }}>
                    {s.curve ? '⌒ curvo' : '— recto'}
                  </button>
                  <div className="mono" style={{ fontSize: 9, textAlign: 'right', flex: 1, color: s.heightJump > 0 ? '#ff6b6b' : (fast ? '#ff6b6b' : (slow ? '#7dd3fc' : '#6f688a')) }}
                    title={s.heightJump > 0 ? `Sube ${s.heightJump.toFixed(1)}m sin rampa` : fast ? '¡Muy rápido! Correr fuerte' : slow ? 'Muy lento' : 'Velocidad normal'}>
                    {s.distance.toFixed(1)}m · {s.speed.toFixed(2)}m/s
                  </div>
                </div>
                <input type="text" value={s.note || ''} placeholder="📝 nota para el bailarín en este tramo (opcional)"
                  onChange={(e) => onSetNote(s.toId, e.target.value)}
                  className="mono" style={{ width: '100%', boxSizing: 'border-box', background: 'transparent', border: 'none', borderTop: '1px dashed #241f30', color: '#cfc7e0', fontSize: 9, padding: '3px 5px', outline: 'none' }} />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function SyncPanel({ dancer, otherDancers, targetId, onTargetChange, onAlign, onMatchSpeed, onSnapToBeat, bpm, mirrorPartnerId, mirrorAxisVal, onMirrorPartnerChange, onMirrorAxisChange, onMirrorEntirePath }) {
  const target = otherDancers.find((d) => d.id === targetId);
  const speedDiff = target ? dancer.defaultSpeed - target.defaultSpeed : 0;
  const mirrorPartner = otherDancers.find((d) => d.id === mirrorPartnerId);
  return (
    <div style={{ background: '#0a0910', border: '1px solid #1c1a28', borderRadius: 8, padding: '8px 10px', marginBottom: 8 }}>
      <div className="mono" style={{ fontSize: 9, color: '#8a83a0', letterSpacing: '0.15em', marginBottom: 6 }}>⏱ SINCRONIZACIÓN</div>

      <button onClick={onSnapToBeat} className="mono btn" style={{
        width: '100%', padding: '6px 8px', background: '#150f22', color: '#c084fc', border: '1px solid #2a2440',
        borderRadius: 8, fontSize: 9, cursor: 'pointer', letterSpacing: '0.1em', fontWeight: 700, marginBottom: 8,
      }} title={`Redondea todas las marcas de este bailarín a la grilla de ${bpm} BPM`}>
        🎵 AJUSTAR MARCAS AL COMPÁS ({bpm} BPM)
      </button>

      {otherDancers.length === 0 ? (
        <p className="mono" style={{ fontSize: 9, color: '#6f688a', margin: 0 }}>Agregá otro bailarín para poder sincronizar entre ellos.</p>
      ) : (
        <>
          <div className="mono" style={{ fontSize: 9, color: '#8a83a0', marginBottom: 3, letterSpacing: '0.1em' }}>SINCRONIZAR CON</div>
          <select value={targetId || ''} onChange={(e) => onTargetChange(e.target.value ? Number(e.target.value) || e.target.value : null)}
            className="mono" style={{ width: '100%', background: '#0a0910', border: '1px solid #272238', color: '#f2e9db', padding: '4px 6px', fontSize: 11, borderRadius: 6, marginBottom: 6 }}>
            <option value="">— elegir bailarín —</option>
            {otherDancers.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
          {target && (
            <>
              <div className="mono" style={{
                fontSize: 9, marginBottom: 6, padding: '4px 6px', borderRadius: 6,
                background: Math.abs(speedDiff) < 0.05 ? '#12181a' : '#1a1410',
                color: Math.abs(speedDiff) < 0.05 ? '#51cf66' : '#c084fc',
              }}>
                {Math.abs(speedDiff) < 0.05
                  ? `✓ misma velocidad que ${target.name}`
                  : `${dancer.name} es ${Math.abs(speedDiff).toFixed(1)}m/s ${speedDiff > 0 ? 'más rápido' : 'más lento'} que ${target.name}`}
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                <button onClick={onAlign} className="mono btn" style={{ flex: 1, padding: '6px 4px', background: '#272238', color: '#7dd3fc', border: '1px solid #2a2440', borderRadius: 6, fontSize: 9, cursor: 'pointer', letterSpacing: '0.05em', fontWeight: 700 }}
                  title={`Corre todo el recorrido de ${dancer.name} para que coincida en el tiempo actual con ${target.name}`}>
                  🎯 ALINEAR AHORA
                </button>
                <button onClick={onMatchSpeed} className="mono btn" style={{ flex: 1, padding: '6px 4px', background: '#272238', color: '#c084fc', border: '1px solid #2a2440', borderRadius: 6, fontSize: 9, cursor: 'pointer', letterSpacing: '0.05em', fontWeight: 700 }}
                  title={`Copia la velocidad de ${target.name}`}>
                  ⚡ IGUALAR VELOCIDAD
                </button>
              </div>
            </>
          )}

          <div className="mono" style={{ fontSize: 9, color: '#8a83a0', margin: '10px 0 3px', letterSpacing: '0.1em', borderTop: '1px dashed #1c1a28', paddingTop: 8 }}>🪞 ESPEJO / SIMETRÍA</div>
          <select value={mirrorPartnerId || ''} onChange={(e) => onMirrorPartnerChange(e.target.value ? Number(e.target.value) || e.target.value : null)}
            className="mono" style={{ width: '100%', background: '#0a0910', border: '1px solid #272238', color: '#f2e9db', padding: '4px 6px', fontSize: 11, borderRadius: 6, marginBottom: 6 }}>
            <option value="">— ninguno —</option>
            {otherDancers.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
          {mirrorPartner && (
            <>
              <div style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
                <button onClick={() => onMirrorAxisChange('vertical')} className="mono"
                  style={{ flex: 1, padding: '5px 4px', borderRadius: 6, fontSize: 9, cursor: 'pointer', letterSpacing: '0.05em', fontWeight: 700, border: 'none',
                    background: mirrorAxisVal !== 'horizontal' ? '#f472b6' : '#1c1a28', color: mirrorAxisVal !== 'horizontal' ? '#170f22' : '#8a83a0' }}>
                  ↔ izq/der
                </button>
                <button onClick={() => onMirrorAxisChange('horizontal')} className="mono"
                  style={{ flex: 1, padding: '5px 4px', borderRadius: 6, fontSize: 9, cursor: 'pointer', letterSpacing: '0.05em', fontWeight: 700, border: 'none',
                    background: mirrorAxisVal === 'horizontal' ? '#f472b6' : '#1c1a28', color: mirrorAxisVal === 'horizontal' ? '#170f22' : '#8a83a0' }}>
                  ↕ fondo/frente
                </button>
              </div>
              <p className="mono" style={{ fontSize: 9, color: '#6f688a', margin: '0 0 6px', lineHeight: 1.4 }}>
                Cada marca nueva que le pongas a {dancer.name} se refleja automáticamente en {mirrorPartner.name}.
              </p>
              <button onClick={onMirrorEntirePath} className="mono btn" style={{ width: '100%', padding: '6px 8px', background: '#272238', color: '#f472b6', border: '1px solid #2a2440', borderRadius: 6, fontSize: 9, cursor: 'pointer', letterSpacing: '0.05em', fontWeight: 700 }}
                title={`Reemplaza TODO el camino de ${mirrorPartner.name} por el espejo del de ${dancer.name}`}>
                🪞 ESPEJAR TODO EL CAMINO YA HECHO
              </button>
            </>
          )}
        </>
      )}
    </div>
  );
}

function LightRow({ light, intensity, hasKeyframe, selected, keyframeCount, onSelect, onUpdate, onIntensityChange, onRemove, onBeginEdit = () => {} }) {
  const [editing, setEditing] = useState(false);
  const typeLabel = light.type === 'spot' ? 'FOCO' : light.type === 'flash' ? 'FLASH' : 'LÁSER';
  return (
    <div onClick={onSelect} style={{
      padding: 10, borderRadius: 10, marginBottom: 6,
      background: selected ? '#1c1730' : '#14121f',
      border: selected ? `1px solid ${light.color}` : '1px solid #1c1a28', cursor: 'pointer',
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <input type="color" value={light.color}
          onFocus={onBeginEdit}
          onChange={(e) => onUpdate({ color: e.target.value })}
          onClick={(e) => e.stopPropagation()}
          style={{ width: 22, height: 22, border: 'none', background: 'transparent', padding: 0, cursor: 'pointer', flexShrink: 0 }} />
        <LightIcon type={light.type} color={light.color} size={17} />
        {editing ? (
          <input autoFocus value={light.name}
            onFocus={onBeginEdit}
            onChange={(e) => onUpdate({ name: e.target.value })}
            onBlur={() => setEditing(false)}
            onKeyDown={(e) => e.key === 'Enter' && setEditing(false)}
            onClick={(e) => e.stopPropagation()}
            style={{ background: '#0a0910', border: '1px solid #2a2440', color: '#f2e9db', flex: 1, fontSize: 13, outline: 'none', padding: '2px 4px', borderRadius: 6 }} />
        ) : (
          <div onClick={onDoubleTap((e) => { e.stopPropagation(); setEditing(true); })} style={{ flex: 1, fontSize: 13, fontWeight: 500 }}>{light.name}</div>
        )}
        <span className="mono" style={{ fontSize: 9, color: '#8a83a0', letterSpacing: '0.1em' }}>{typeLabel}</span>
        <div className="mono" style={{ fontSize: 10, color: '#6f688a' }}>{keyframeCount}</div>
        <button onClick={(e) => { e.stopPropagation(); onRemove(); }} className="icon-btn" title="Eliminar">×</button>
      </div>
      {light.type === 'spot' && (
        <div style={{ marginTop: 10 }}>
          <div className="mono" style={{ display: 'flex', justifyContent: 'space-between', fontSize: 9, color: '#8a83a0', marginBottom: 3, letterSpacing: '0.1em' }}>
            <span>RADIO DEL HAZ</span><span>{light.radius.toFixed(1)}m</span>
          </div>
          <input type="range" min={0.5} max={8} step={0.5} value={light.radius}
            onFocus={onBeginEdit}
            onChange={(e) => onUpdate({ radius: Number(e.target.value) })}
            onClick={(e) => e.stopPropagation()}
            style={{ width: '100%', accentColor: light.color }} />
          <div className="mono" style={{ display: 'flex', justifyContent: 'space-between', fontSize: 9, color: '#8a83a0', marginBottom: 3, letterSpacing: '0.1em', marginTop: 8 }}>
            <span>ALTURA DE PARRILLA</span><span>{(light.rigHeight || 6).toFixed(1)}m</span>
          </div>
          <input type="range" min={2} max={10} step={0.5} value={light.rigHeight || 6}
            onFocus={onBeginEdit}
            onChange={(e) => onUpdate({ rigHeight: Number(e.target.value) })}
            onClick={(e) => e.stopPropagation()}
            style={{ width: '100%', accentColor: light.color }} />
        </div>
      )}
      {light.type === 'flash' && (
        <div style={{ marginTop: 10 }}>
          <div className="mono" style={{ display: 'flex', justifyContent: 'space-between', fontSize: 9, color: '#8a83a0', marginBottom: 3, letterSpacing: '0.1em' }}>
            <span>DURACIÓN DEL DESTELLO</span><span>{(light.flashDuration || 0.15).toFixed(2)}s</span>
          </div>
          <input type="range" min={0.05} max={1} step={0.05} value={light.flashDuration || 0.15}
            onFocus={onBeginEdit}
            onChange={(e) => onUpdate({ flashDuration: Number(e.target.value) })}
            onClick={(e) => e.stopPropagation()}
            style={{ width: '100%', accentColor: light.color }} />
          <p className="mono" style={{ fontSize: 9, color: '#6f688a', marginTop: 6, letterSpacing: '0.05em', lineHeight: 1.4 }}>
            Click en el escenario dispara flash en el tiempo actual.
          </p>
        </div>
      )}
      {light.type === 'laser' && (
        <div style={{ marginTop: 8, display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 6 }} onClick={(e) => e.stopPropagation()}>
          <NumField label="ORIG X" value={light.originX} min={-2} max={20} step={0.5} onBeginEdit={onBeginEdit} onChange={(v) => onUpdate({ originX: v })} />
          <NumField label="ORIG Y" value={light.originY} min={-2} max={20} step={0.5} onBeginEdit={onBeginEdit} onChange={(v) => onUpdate({ originY: v })} />
          <NumField label="ORIG Z" value={light.originZ || 4} min={0} max={10} step={0.5} unit="m" onBeginEdit={onBeginEdit} onChange={(v) => onUpdate({ originZ: v })} />
          <p className="mono" style={{ fontSize: 9, color: '#6f688a', gridColumn: '1 / -1', margin: 0, lineHeight: 1.4 }}>
            💡 También podés arrastrar el punto de origen (○ punteado) directo en el escenario cenital.
          </p>
        </div>
      )}
      {(light.type === 'spot' || light.type === 'laser') && (
        <div style={{ marginTop: 8 }}>
          <div className="mono" style={{ display: 'flex', justifyContent: 'space-between', fontSize: 9, color: '#8a83a0', marginBottom: 3, letterSpacing: '0.1em' }}>
            <span>INTENSIDAD EN EL MOMENTO</span>
            <span>{hasKeyframe ? `${Math.round(intensity)}%` : '—'}</span>
          </div>
          <input type="range" min={0} max={100} step={5} value={intensity}
            onFocus={onBeginEdit}
            onChange={(e) => onIntensityChange(Number(e.target.value))}
            onClick={(e) => e.stopPropagation()}
            disabled={!hasKeyframe}
            style={{ width: '100%', accentColor: light.color, opacity: hasKeyframe ? 1 : 0.3 }} />
        </div>
      )}
    </div>
  );
}

function StageInfo({ selected, currentTime, keyframes, dancers, lights, stageElements, interp }) {
  if (!selected) return <div style={{ height: 26, marginBottom: 10 }} />;
  if (selected.type === 'stage') {
    const el = stageElements.find((e) => e.id === selected.id);
    if (!el) return <div style={{ height: 26, marginBottom: 10 }} />;
    return (
      <div className="mono" style={{ fontSize: 10, color: '#8a83a0', marginBottom: 10, display: 'flex', gap: 20, letterSpacing: '0.1em' }}>
        <span>SEL: <span style={{ color: '#c084fc', fontWeight: 700 }}>{el.name}</span></span>
        <span>TIPO: {el.type === 'ramp' ? 'RAMPA' : 'PLATAFORMA'}</span>
        <span>ALTURA: <span style={{ color: '#f2e9db' }}>{el.z.toFixed(1)}m</span></span>
      </div>
    );
  }
  const entity = selected.type === 'dancer' ? dancers.find((d) => d.id === selected.id) : lights.find((l) => l.id === selected.id);
  if (!entity) return <div style={{ height: 26, marginBottom: 10 }} />;
  const kfs = keyframes.filter((k) => k.entityType === selected.type && k.entityId === selected.id);
  const pos = interp(selected.type, selected.id, currentTime);
  return (
    <div className="mono" style={{ fontSize: 10, color: '#8a83a0', marginBottom: 10, display: 'flex', gap: 20, letterSpacing: '0.1em' }}>
      <span>SEL: <span style={{ color: entity.color, fontWeight: 700 }}>{entity.name}</span></span>
      {selected.type === 'dancer' && entity.role && (
        <span>ROL: <span style={{ color: entity.role === 'principal' ? '#c084fc' : '#8a83a0' }}>{entity.role.toUpperCase()}</span></span>
      )}
      {selected.type === 'dancer' && (
        <span>VEL: <span style={{ color: '#f2e9db' }}>{(entity.defaultSpeed || 1.5).toFixed(1)}m/s</span></span>
      )}
      <span>MARCAS: {kfs.length}</span>
      {pos && <span>POS: <span style={{ color: '#f2e9db' }}>{pos.x.toFixed(1)} · {pos.y.toFixed(1)}</span></span>}
    </div>
  );
}

// ================ STAGE VIEWS ================

function CenitalView({ svgRef, gridCols, gridRows, pad, stageElements, renderedDancers, renderedLights, lights, keyframes, currentTime, selected, trail, entityColor, flashOverlay, onPoint, recording = false, onDragPoint = () => {}, screens = [], allDancerTrails = [], onDragOrigin = () => {}, onOriginDragStart = () => {}, onMoveStageElement = () => {}, onResizeStageElement = () => {}, onBeginStageEdit = () => {}, maxHeight, onDragCurvePoint = () => {}, onCurveDragStart = () => {}, nextGhosts = [], previewSlots = [], facings = {}, crossNow = [], interactive = false, tool = 'mover', groupIds = [], onDancerTap = () => {}, onDancerDragStart = () => {}, onDancerDragMove = () => {}, onDancerDragEnd = () => {}, onLasso = () => {}, onPathDrawn = () => {}, onTrazoEmpty = () => {}, presetActive = false, presetSel = null, onPresetSlot = () => {}, onPresetDancer = () => {}, presetSelDancer = null }) {
  const draggingRef = useRef(false);
  // ---- Gestos directos: arrastrar un bailarín, lazo y trazo ----
  const [livePath, setLivePath] = useState(null); // { kind: 'lasso'|'trazo', pts, color }
  const gestureRef = useRef(null);
  const rawGrid = (clientX, clientY) => {
    const svg = svgRef.current;
    if (!svg) return null;
    const pt = svg.createSVGPoint();
    pt.x = clientX; pt.y = clientY;
    const ctm = svg.getScreenCTM();
    if (!ctm) return null;
    const cur = pt.matrixTransform(ctm.inverse());
    return { gx: Math.max(-1, Math.min(gridCols + 1, cur.x)), gy: Math.max(-1, Math.min(gridRows + 1, cur.y)) };
  };
  const beginGesture = (kind, id, clientX, clientY, isTouch, color) => {
    if (gestureRef.current) return; // ya hay un gesto en curso (segundo dedo): se ignora
    const p = rawGrid(clientX, clientY);
    if (!p) return;
    gestureRef.current = { kind, id, pts: [p], moved: false, start: p, color };
    if (kind === 'drag') onDancerDragStart(id, p.gx, p.gy);
    const move = (x, y) => {
      const g = gestureRef.current;
      if (!g) return;
      const q = rawGrid(x, y);
      if (!q) return;
      if (!g.moved && Math.hypot(q.gx - g.start.gx, q.gy - g.start.gy) < 0.18) return;
      g.moved = true;
      if (g.kind === 'drag') { onDancerDragMove(q.gx, q.gy); return; }
      const last = g.pts[g.pts.length - 1];
      if (Math.hypot(q.gx - last.gx, q.gy - last.gy) >= 0.08) { g.pts.push(q); setLivePath({ kind: g.kind, pts: g.pts.slice(), color: g.color }); }
    };
    const onTouchMove = (ev) => { if (ev.touches.length) { ev.preventDefault(); move(ev.touches[0].clientX, ev.touches[0].clientY); } };
    const onMouseMove = (ev) => move(ev.clientX, ev.clientY);
    const cleanup = () => {
      window.removeEventListener('touchmove', onTouchMove);
      window.removeEventListener('touchend', end);
      window.removeEventListener('touchcancel', end);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', end);
      activeDragCleanupRef.current = null;
    };
    function end() {
      cleanup();
      const g = gestureRef.current;
      gestureRef.current = null;
      setLivePath(null);
      if (!g) return;
      if (g.kind === 'drag') onDancerDragEnd(g.moved);
      else if (g.kind === 'lasso') { if (!g.moved && g.id != null) onDancerTap(g.id); else onLasso(g.moved ? g.pts : []); }
      else if (g.kind === 'trazo' && g.moved && g.pts.length > 1) onPathDrawn(g.id, g.pts);
    }
    activeDragCleanupRef.current = cleanup;
    if (isTouch) {
      window.addEventListener('touchmove', onTouchMove, { passive: false });
      window.addEventListener('touchend', end);
      window.addEventListener('touchcancel', end);
    } else {
      window.addEventListener('mousemove', onMouseMove);
      window.addEventListener('mouseup', end);
    }
  };
  const dancerDown = (e, d, isTouch) => {
    if (presetActive) { e.stopPropagation(); onPresetDancer(d.id); return; } // figura en modo manual: "quién va"
    if (!interactive || recording) return; // grabando: lo maneja el escenario
    e.stopPropagation();
    if (isTouch && e.touches.length > 1) return; // dos dedos: no es un arrastre
    const pt = isTouch ? e.touches[0] : e;
    if (!pt) return;
    if (tool === 'lazo') { beginGesture('lasso', d.id, pt.clientX, pt.clientY, isTouch, '#5eead4'); return; } // sin mover = sumar/sacar del grupo
    onDancerTap(d.id);
    beginGesture(tool === 'trazo' ? 'trazo' : 'drag', d.id, pt.clientX, pt.clientY, isTouch, d.color);
  };
  // Devuelve true si el toque en el escenario vacío lo toma una herramienta (lazo/trazo)
  const stageToolDown = (clientX, clientY, isTouch) => {
    if (!interactive || recording) return false;
    if (tool === 'lazo') { beginGesture('lasso', null, clientX, clientY, isTouch, '#5eead4'); return true; }
    if (tool === 'trazo') { onTrazoEmpty(); return true; }
    return false;
  };
  // Si el componente se desmonta a mitad de un arrastre (ej: cambiaste de vista/paso con el
  // mouse apretado), esto evita que los listeners de window queden vivos para siempre.
  const activeDragCleanupRef = useRef(null);
  useEffect(() => {
    return () => { if (activeDragCleanupRef.current) activeDragCleanupRef.current(); };
  }, []);

  const clientToGrid = (clientX, clientY) => {
    const svg = svgRef.current;
    if (!svg) return null;
    const pt = svg.createSVGPoint();
    pt.x = clientX; pt.y = clientY;
    const ctm = svg.getScreenCTM();
    if (!ctm) return null;
    const cur = pt.matrixTransform(ctm.inverse());
    return {
      gx: Math.max(-2, Math.min(gridCols + 2, Math.round(cur.x * 2) / 2)),
      gy: Math.max(-2, Math.min(gridRows + 2, Math.round(cur.y * 2) / 2)),
    };
  };

  // Mover una plataforma arrastrándola por el cuerpo (no hace falta tipear X/Y)
  const startElementMove = (e, el) => {
    e.stopPropagation();
    onBeginStageEdit();
    const start = clientToGrid(e.clientX, e.clientY);
    if (!start) return;
    const orig = { x: el.x, y: el.y };
    const onMove = (ev) => {
      const p = clientToGrid(ev.clientX, ev.clientY);
      if (!p) return;
      const dx = p.gx - start.gx, dy = p.gy - start.gy;
      onMoveStageElement(el.id, Math.max(0, orig.x + dx), Math.max(0, orig.y + dy));
    };
    const onUp = () => { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); activeDragCleanupRef.current = null; };
    activeDragCleanupRef.current = onUp;
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };
  const startElementTouchMove = (e, el) => {
    e.stopPropagation();
    if (e.touches.length === 0) return;
    onBeginStageEdit();
    const start = clientToGrid(e.touches[0].clientX, e.touches[0].clientY);
    if (!start) return;
    const orig = { x: el.x, y: el.y };
    const onMove = (ev) => {
      if (ev.touches.length === 0) return;
      ev.preventDefault();
      const p = clientToGrid(ev.touches[0].clientX, ev.touches[0].clientY);
      if (!p) return;
      const dx = p.gx - start.gx, dy = p.gy - start.gy;
      onMoveStageElement(el.id, Math.max(0, orig.x + dx), Math.max(0, orig.y + dy));
    };
    const onEnd = () => { window.removeEventListener('touchmove', onMove); window.removeEventListener('touchend', onEnd); activeDragCleanupRef.current = null; };
    activeDragCleanupRef.current = onEnd;
    window.addEventListener('touchmove', onMove, { passive: false });
    window.addEventListener('touchend', onEnd);
  };

  // Redimensionar tirando de una manija — funciona aunque la plataforma esté rotada: el
  // movimiento del mouse (mundo) se vuelve a proyectar sobre los ejes propios de la plataforma.
  const resizeFromDelta = (orig, rot, wdx, wdy, handle) => {
    const rad = (rot * Math.PI) / 180;
    const localDX = wdx * Math.cos(rad) + wdy * Math.sin(rad);
    const localDY = -wdx * Math.sin(rad) + wdy * Math.cos(rad);
    let { x, y, w, d } = orig;
    if (handle.includes('w')) { w = Math.max(0.5, orig.w - localDX); x = orig.x + (orig.w - w); }
    if (handle.includes('e')) { w = Math.max(0.5, orig.w + localDX); }
    if (handle.includes('n')) { d = Math.max(0.5, orig.d - localDY); y = orig.y + (orig.d - d); }
    if (handle.includes('s')) { d = Math.max(0.5, orig.d + localDY); }
    return { x, y, w, d };
  };
  const startElementResize = (e, el, handle) => {
    e.stopPropagation();
    onBeginStageEdit();
    const start = clientToGrid(e.clientX, e.clientY);
    if (!start) return;
    const orig = { x: el.x, y: el.y, w: el.w, d: el.d };
    const rot = el.rot || 0;
    const onMove = (ev) => {
      const p = clientToGrid(ev.clientX, ev.clientY);
      if (!p) return;
      onResizeStageElement(el.id, resizeFromDelta(orig, rot, p.gx - start.gx, p.gy - start.gy, handle));
    };
    const onUp = () => { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); activeDragCleanupRef.current = null; };
    activeDragCleanupRef.current = onUp;
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };
  const startElementTouchResize = (e, el, handle) => {
    e.stopPropagation();
    if (e.touches.length === 0) return;
    onBeginStageEdit();
    const start = clientToGrid(e.touches[0].clientX, e.touches[0].clientY);
    if (!start) return;
    const orig = { x: el.x, y: el.y, w: el.w, d: el.d };
    const rot = el.rot || 0;
    const onMove = (ev) => {
      if (ev.touches.length === 0) return;
      ev.preventDefault();
      const p = clientToGrid(ev.touches[0].clientX, ev.touches[0].clientY);
      if (!p) return;
      onResizeStageElement(el.id, resizeFromDelta(orig, rot, p.gx - start.gx, p.gy - start.gy, handle));
    };
    const onEnd = () => { window.removeEventListener('touchmove', onMove); window.removeEventListener('touchend', onEnd); activeDragCleanupRef.current = null; };
    activeDragCleanupRef.current = onEnd;
    window.addEventListener('touchmove', onMove, { passive: false });
    window.addEventListener('touchend', onEnd);
  };

  const startOriginDrag = (e, lightId) => {
    e.stopPropagation();
    onOriginDragStart();
    const onMove = (ev) => { const p = clientToGrid(ev.clientX, ev.clientY); if (p) onDragOrigin(lightId, p.gx, p.gy); };
    const onUp = () => { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); activeDragCleanupRef.current = null; };
    activeDragCleanupRef.current = onUp;
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };
  const startOriginTouchDrag = (e, lightId) => {
    e.stopPropagation();
    onOriginDragStart();
    const onMove = (ev) => { if (ev.touches.length > 0) { ev.preventDefault(); const p = clientToGrid(ev.touches[0].clientX, ev.touches[0].clientY); if (p) onDragOrigin(lightId, p.gx, p.gy); } };
    const onEnd = () => { window.removeEventListener('touchmove', onMove); window.removeEventListener('touchend', onEnd); activeDragCleanupRef.current = null; };
    activeDragCleanupRef.current = onEnd;
    window.addEventListener('touchmove', onMove, { passive: false });
    window.addEventListener('touchend', onEnd);
  };

  const startCurveDrag = (e, kfId) => {
    e.stopPropagation();
    onCurveDragStart();
    const onMove = (ev) => { const p = clientToGrid(ev.clientX, ev.clientY); if (p) onDragCurvePoint(kfId, p.gx, p.gy); };
    const onUp = () => { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); activeDragCleanupRef.current = null; };
    activeDragCleanupRef.current = onUp;
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };
  const startCurveTouchDrag = (e, kfId) => {
    e.stopPropagation();
    onCurveDragStart();
    const onMove = (ev) => { if (ev.touches.length > 0) { ev.preventDefault(); const p = clientToGrid(ev.touches[0].clientX, ev.touches[0].clientY); if (p) onDragCurvePoint(kfId, p.gx, p.gy); } };
    const onEnd = () => { window.removeEventListener('touchmove', onMove); window.removeEventListener('touchend', onEnd); activeDragCleanupRef.current = null; };
    activeDragCleanupRef.current = onEnd;
    window.addEventListener('touchmove', onMove, { passive: false });
    window.addEventListener('touchend', onEnd);
  };

  const startMouseDrag = () => {
    draggingRef.current = true;
    const onMove = (ev) => { if (draggingRef.current) onDragPoint(ev.clientX, ev.clientY); };
    const onUp = () => {
      draggingRef.current = false;
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      activeDragCleanupRef.current = null;
    };
    activeDragCleanupRef.current = onUp;
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const startTouchDrag = () => {
    draggingRef.current = true;
    const onMove = (ev) => { if (draggingRef.current && ev.touches.length > 0) { ev.preventDefault(); onDragPoint(ev.touches[0].clientX, ev.touches[0].clientY); } };
    const onEnd = () => {
      draggingRef.current = false;
      window.removeEventListener('touchmove', onMove);
      window.removeEventListener('touchend', onEnd);
      activeDragCleanupRef.current = null;
    };
    activeDragCleanupRef.current = onEnd;
    window.addEventListener('touchmove', onMove, { passive: false });
    window.addEventListener('touchend', onEnd);
  };

  return (
    <svg ref={svgRef} className="coreus-stage"
      viewBox={`${-pad} ${-pad} ${gridCols + pad * 2} ${gridRows + pad * 2}`}
      onMouseDown={(e) => { if (stageToolDown(e.clientX, e.clientY, false)) return; onPoint(e.clientX, e.clientY); if (recording) startMouseDrag(); }}
      onTouchStart={(e) => {
        if (e.touches.length > 0) {
          e.preventDefault();
          if (e.touches.length > 1 && interactive) return; // dos dedos sobre el escenario: nada
          if (stageToolDown(e.touches[0].clientX, e.touches[0].clientY, true)) return;
          onPoint(e.touches[0].clientX, e.touches[0].clientY);
          if (recording) startTouchDrag();
        }
      }}
      style={{ width: '100%', maxHeight, display: 'block', background: '#0a0910', border: recording ? '1px solid #ff5470' : '1px solid #272238', cursor: recording ? 'crosshair' : (selected ? 'crosshair' : 'default'), touchAction: 'none', boxShadow: recording ? '0 0 16px rgba(255,77,77,0.25)' : 'none' }}>
      <rect x={0} y={0} width={gridCols} height={gridRows} fill="#1a1628" />
      {Array.from({ length: gridCols + 1 }, (_, i) => (
        <line key={`v${i}`} x1={i} y1={0} x2={i} y2={gridRows}
          stroke={i % 4 === 0 ? '#3a3350' : '#2a2440'} strokeWidth={i % 4 === 0 ? 0.03 : 0.015} />
      ))}
      {Array.from({ length: gridRows + 1 }, (_, i) => (
        <line key={`h${i}`} x1={0} y1={i} x2={gridCols} y2={i}
          stroke={i % 4 === 0 ? '#3a3350' : '#2a2440'} strokeWidth={i % 4 === 0 ? 0.03 : 0.015} />
      ))}
      <line x1={gridCols / 2} y1={0} x2={gridCols / 2} y2={gridRows} stroke="#57516c" strokeWidth={0.018} strokeDasharray="0.25 0.2" />

      {screens.map((sc) => {
        const thickness = 0.15;
        let rect;
        if (sc.side === 'back') {
          const w = Math.min(sc.width, gridCols);
          rect = { x: (gridCols - w) / 2, y: -thickness - 0.05, w, h: thickness, rot: 0 };
        } else if (sc.side === 'left') {
          const h = Math.min(sc.width, gridRows);
          rect = { x: -thickness - 0.05, y: (gridRows - h) / 2, w: thickness, h, rot: 0 };
        } else if (sc.side === 'right') {
          const h = Math.min(sc.width, gridRows);
          rect = { x: gridCols + 0.05, y: (gridRows - h) / 2, w: thickness, h, rot: 0 };
        } else if (sc.side === 'front-left') {
          // Pantalla de esquina, angulada mirando al público — como un IMAG de concierto real
          const w = Math.min(sc.width, Math.max(gridCols, gridRows));
          rect = { x: -w / 2, y: -thickness / 2, w, h: thickness, rot: -40, cx: -0.2, cy: gridRows + 0.2 };
        } else {
          const w = Math.min(sc.width, Math.max(gridCols, gridRows));
          rect = { x: -w / 2, y: -thickness / 2, w, h: thickness, rot: 40, cx: gridCols + 0.2, cy: gridRows + 0.2 };
        }
        const cx = rect.cx ?? (rect.x + rect.w / 2);
        const cy = rect.cy ?? (rect.y + rect.h / 2);
        const isCorner = sc.side === 'front-left' || sc.side === 'front-right';
        return (
          <g key={sc.id} transform={isCorner ? `translate(${cx} ${cy}) rotate(${rect.rot})` : undefined}>
            <rect x={rect.x} y={rect.y} width={rect.w} height={rect.h} fill="#7dd3fc" opacity={0.7} />
            <rect x={rect.x} y={rect.y} width={rect.w} height={rect.h} fill="none" stroke="#7dd3fc" strokeWidth={0.02} opacity={0.9} />
            {isCorner && <line x1={0} y1={0} x2={0} y2={-0.6} stroke="#7dd3fc" strokeWidth={0.02} opacity={0.4} strokeDasharray="0.06 0.06" />}
          </g>
        );
      })}

      {stageElements.map((el) => {
        const bright = 18 + Math.min(el.z * 12, 40);
        const fill = `hsl(268, 20%, ${bright}%)`;
        const isSel = selected?.type === 'stage' && selected.id === el.id;
        const cx = el.x + el.w / 2, cy = el.y + el.d / 2;
        const handles = isSel ? [
          { h: 'nw', x: el.x, y: el.y, cursor: 'nwse-resize' },
          { h: 'n', x: el.x + el.w / 2, y: el.y, cursor: 'ns-resize' },
          { h: 'ne', x: el.x + el.w, y: el.y, cursor: 'nesw-resize' },
          { h: 'e', x: el.x + el.w, y: el.y + el.d / 2, cursor: 'ew-resize' },
          { h: 'se', x: el.x + el.w, y: el.y + el.d, cursor: 'nwse-resize' },
          { h: 's', x: el.x + el.w / 2, y: el.y + el.d, cursor: 'ns-resize' },
          { h: 'sw', x: el.x, y: el.y + el.d, cursor: 'nesw-resize' },
          { h: 'w', x: el.x, y: el.y + el.d / 2, cursor: 'ew-resize' },
        ] : [];
        return (
          <g key={el.id} transform={el.rot ? `rotate(${el.rot} ${cx} ${cy})` : undefined}>
            {isSel && (
              <rect x={el.x} y={el.y} width={el.w} height={el.d}
                fill="none" stroke="rgba(192,132,252,0.6)" strokeWidth={0.18} opacity={0.5}
                style={{ filter: 'blur(3px)' }} pointerEvents="none" />
            )}
            <rect x={el.x} y={el.y} width={el.w} height={el.d}
              fill={fill} stroke={isSel ? '#c084fc' : '#57516c'} strokeWidth={isSel ? 0.05 : 0.025} opacity={0.85}
              style={{ cursor: isSel ? 'move' : 'pointer' }}
              onMouseDown={(e) => { if (isSel) startElementMove(e, el); }}
              onTouchStart={(e) => { if (isSel) startElementTouchMove(e, el); }} />
            {el.type === 'ramp' && Array.from({ length: 5 }, (_, i) => {
              const t = (i + 1) / 6;
              let x1, y1, x2, y2;
              if (el.dir === 'N' || el.dir === 'S') { y1 = el.y + t * el.d; y2 = y1; x1 = el.x; x2 = el.x + el.w; }
              else { x1 = el.x + t * el.w; x2 = x1; y1 = el.y; y2 = el.y + el.d; }
              return <line key={i} x1={x1} y1={y1} x2={x2} y2={y2} stroke="#c084fc" strokeWidth={0.015} opacity={0.4} pointerEvents="none" />;
            })}
            {el.type === 'stairs' && (() => {
              const n = Math.max(2, el.steps || 6);
              const vertical = el.dir === 'N' || el.dir === 'S';
              const reversed = el.dir === 'N' || el.dir === 'W'; // el peldaño más alto queda del lado opuesto a "sube hacia"
              return Array.from({ length: n }, (_, i) => {
                const stepBright = 14 + (i / (n - 1)) * 30;
                const idx = reversed ? n - 1 - i : i;
                let sx, sy, sw, sd;
                if (vertical) { sw = el.w; sd = el.d / n; sx = el.x; sy = el.y + idx * sd; }
                else { sd = el.d; sw = el.w / n; sy = el.y; sx = el.x + idx * sw; }
                return (
                  <g key={i} pointerEvents="none">
                    <rect x={sx} y={sy} width={sw} height={sd} fill={`hsl(268, 18%, ${stepBright}%)`} stroke="#0a0910" strokeWidth={0.012} opacity={0.9} />
                  </g>
                );
              });
            })()}
            <text x={el.x + 0.15} y={el.y + 0.35} fontSize={0.25} fill="#f2e9db" className="mono" opacity={0.7} pointerEvents="none">{el.name}</text>
            <text x={el.x + el.w / 2} y={el.y + el.d / 2 + 0.1} fontSize={0.4} fill="#c084fc" className="mono" textAnchor="middle" fontWeight={700} pointerEvents="none">
              {el.z.toFixed(1)}
              {el.type === 'ramp' && <tspan fontSize={0.22} dx={0.08}>↗</tspan>}
              {el.type === 'stairs' && <tspan fontSize={0.22} dx={0.08}>☰</tspan>}
            </text>
            {handles.map((hd) => (
              <rect key={hd.h} x={hd.x - 0.14} y={hd.y - 0.14} width={0.28} height={0.28}
                fill="#0a0910" stroke="#c084fc" strokeWidth={0.03} style={{ cursor: hd.cursor }}
                onMouseDown={(e) => startElementResize(e, el, hd.h)}
                onTouchStart={(e) => startElementTouchResize(e, el, hd.h)} />
            ))}
          </g>
        );
      })}

      {Array.from({ length: gridCols + 1 }, (_, i) => (
        i % 2 === 0 && <text key={`cn${i}`} x={i} y={-0.18} fontSize={0.3} fill="#6f688a" textAnchor="middle" className="mono">{i}</text>
      ))}
      {Array.from({ length: gridRows + 1 }, (_, i) => (
        i % 2 === 0 && <text key={`rn${i}`} x={-0.18} y={i + 0.11} fontSize={0.3} fill="#6f688a" textAnchor="end" className="mono">{i}</text>
      ))}

      <text x={gridCols / 2} y={-0.42} fontSize={0.32} fill="#6f688a" textAnchor="middle" className="mono" style={{ letterSpacing: '0.25em' }}>UPSTAGE · FONDO</text>
      <text x={gridCols / 2} y={gridRows + 0.55} fontSize={0.32} fill="#c084fc" textAnchor="middle" className="mono" style={{ letterSpacing: '0.25em' }}>▼ DOWNSTAGE · PÚBLICO</text>
      <text x={-0.5} y={gridRows / 2} fontSize={0.3} fill="#6f688a" textAnchor="middle" className="mono" style={{ letterSpacing: '0.25em' }} transform={`rotate(-90 ${-0.5} ${gridRows / 2})`}>STAGE RIGHT</text>
      <text x={gridCols + 0.5} y={gridRows / 2} fontSize={0.3} fill="#6f688a" textAnchor="middle" className="mono" style={{ letterSpacing: '0.25em' }} transform={`rotate(90 ${gridCols + 0.5} ${gridRows / 2})`}>STAGE LEFT</text>

      <defs>
        {renderedLights.filter((l) => l.type === 'spot' && l.pos).map((l) => (
          <radialGradient key={`g${l.id}`} id={`light-${l.id}`} cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor={l.color} stopOpacity={0.85 * (l.intensity / 100)} />
            <stop offset="55%" stopColor={l.color} stopOpacity={0.18 * (l.intensity / 100)} />
            <stop offset="100%" stopColor={l.color} stopOpacity={0} />
          </radialGradient>
        ))}
      </defs>
      <g style={{ mixBlendMode: 'screen' }}>
        {renderedLights.filter((l) => l.type === 'spot' && l.pos).map((l) => (
          <circle key={`lh-${l.id}`} cx={l.pos.x} cy={l.pos.y} r={l.radius} fill={`url(#light-${l.id})`} />
        ))}
      </g>
      {renderedLights.filter((l) => l.type === 'spot' && l.pos).map((l) => (
        <g key={`lc-${l.id}`}>
          <circle cx={l.pos.x} cy={l.pos.y} r={0.18} fill={l.color} opacity={l.intensity / 100} />
          <circle cx={l.pos.x} cy={l.pos.y} r={0.09} fill="#fff" opacity={l.intensity / 100} />
          {selected?.type === 'light' && selected.id === l.id && (
            <circle cx={l.pos.x} cy={l.pos.y} r={l.radius} fill="none" stroke={l.color} strokeWidth={0.025} strokeDasharray="0.15 0.15" opacity={0.7} />
          )}
        </g>
      ))}

      {renderedLights.filter((l) => l.type === 'laser' && l.pos && l.intensity > 3).map((l) => {
        const op = l.intensity / 100;
        return (
          <g key={`las-${l.id}`} style={{ mixBlendMode: 'screen' }}>
            <line x1={l.originX} y1={l.originY} x2={l.pos.x} y2={l.pos.y} stroke={l.color} strokeWidth={0.2} opacity={op * 0.25} strokeLinecap="round" />
            <line x1={l.originX} y1={l.originY} x2={l.pos.x} y2={l.pos.y} stroke={l.color} strokeWidth={0.05} opacity={op * 0.9} strokeLinecap="round" />
            <circle cx={l.originX} cy={l.originY} r={0.2} fill={l.color} opacity={0.7} />
            <circle cx={l.pos.x} cy={l.pos.y} r={0.15} fill={l.color} opacity={op} />
          </g>
        );
      })}
      {selected?.type === 'light' && (() => {
        const l = lights.find((x) => x.id === selected.id);
        if (!l || l.type !== 'laser') return null;
        return (
          <g
            onMouseDown={(e) => startOriginDrag(e, l.id)}
            onTouchStart={(e) => startOriginTouchDrag(e, l.id)}
            style={{ cursor: 'grab' }}
          >
            <circle cx={l.originX} cy={l.originY} r={0.45} fill="transparent" />
            <circle cx={l.originX} cy={l.originY} r={0.25} fill="none" stroke={l.color} strokeWidth={0.03} strokeDasharray="0.1 0.08" />
            <circle cx={l.originX} cy={l.originY} r={0.1} fill={l.color} opacity={0.9} />
          </g>
        );
      })()}

      {allDancerTrails.map((t) => (
        <path key={`all-${t.id}`}
          d={t.points.map((k, i) => {
            if (i === 0) return `M ${k.x},${k.y}`;
            const hasCurve = typeof k.curveX === 'number' && typeof k.curveY === 'number';
            return hasCurve ? `Q ${k.curveX},${k.curveY} ${k.x},${k.y}` : `L ${k.x},${k.y}`;
          }).join(' ')}
          fill="none" stroke={t.color} strokeWidth={0.03} opacity={0.35} strokeDasharray="0.1 0.1" />
      ))}

      {trail && trail.length > 1 && (
        <g>
          <defs>
            <linearGradient id="trailGrad" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#7dd3fc" />
              <stop offset="50%" stopColor="#c084fc" />
              <stop offset="100%" stopColor="#f472b6" />
            </linearGradient>
          </defs>
          <path d={trail.map((k, i) => {
              if (i === 0) return `M ${k.x},${k.y}`;
              const hasCurve = typeof k.curveX === 'number' && typeof k.curveY === 'number';
              return hasCurve ? `Q ${k.curveX},${k.curveY} ${k.x},${k.y}` : `L ${k.x},${k.y}`;
            }).join(' ')}
            fill="none" stroke="url(#trailGrad)" className="flow-trail"
            strokeWidth={0.05} strokeDasharray="0.15 0.1" strokeLinecap="round" opacity={0.8} />
          {/* Manijas de curva: arrastrá el punto violeta para arquear el tramo */}
          {trail.map((k, i) => {
            if (i === 0 || typeof k.curveX !== 'number') return null;
            const prev = trail[i - 1];
            return (
              <g key={`curve-${k.id}`}>
                <line x1={prev.x} y1={prev.y} x2={k.curveX} y2={k.curveY} stroke="#f472b6" strokeWidth={0.015} strokeDasharray="0.06 0.06" opacity={0.4} />
                <line x1={k.curveX} y1={k.curveY} x2={k.x} y2={k.y} stroke="#f472b6" strokeWidth={0.015} strokeDasharray="0.06 0.06" opacity={0.4} />
                <circle cx={k.curveX} cy={k.curveY} r={0.4} fill="transparent"
                  onMouseDown={(e) => startCurveDrag(e, k.id)} onTouchStart={(e) => startCurveTouchDrag(e, k.id)}
                  style={{ cursor: 'grab' }} />
                <circle cx={k.curveX} cy={k.curveY} r={0.13} fill="#f472b6" stroke="#0a0910" strokeWidth={0.02} pointerEvents="none" />
              </g>
            );
          })}
          {trail.map((k) => {
            const active = Math.abs(k.time - currentTime) < 0.05;
            return (
              <g key={k.id}>
                <circle cx={k.x} cy={k.y} r={active ? 0.16 : 0.11}
                  fill={active ? entityColor(selected.type, selected.id) : '#0a0910'}
                  stroke={entityColor(selected.type, selected.id)} strokeWidth={0.03} opacity={active ? 1 : 0.7} />
                {active && (
                  <text x={k.x} y={k.y - 0.28} fontSize={0.22} fill="#f2e9db" textAnchor="middle" className="mono" fontWeight={700}>{k.time.toFixed(1)}s</text>
                )}
              </g>
            );
          })}
        </g>
      )}

      {/* Fantasma de la próxima marca: a dónde va cada bailarín (punteado + flecha) */}
      {nextGhosts.map((g) => {
        const hasCurve = typeof g.curveX === 'number' && typeof g.curveY === 'number';
        const tx = hasCurve ? g.curveX : g.fromX, ty = hasCurve ? g.curveY : g.fromY;
        const ang = Math.atan2(g.y - ty, g.x - tx), L = 0.28;
        return (
          <g key={`ghost-${g.id}`} className="next-ghost" pointerEvents="none" opacity={0.75}>
            <path d={hasCurve ? `M ${g.fromX},${g.fromY} Q ${g.curveX},${g.curveY} ${g.x},${g.y}` : `M ${g.fromX},${g.fromY} L ${g.x},${g.y}`}
              fill="none" stroke={g.color} strokeWidth={0.035} strokeDasharray="0.14 0.12" strokeLinecap="round" />
            <path d={`M ${g.x - Math.cos(ang) * 0.36},${g.y - Math.sin(ang) * 0.36} l ${-Math.cos(ang - 0.5) * L},${-Math.sin(ang - 0.5) * L} M ${g.x - Math.cos(ang) * 0.36},${g.y - Math.sin(ang) * 0.36} l ${-Math.cos(ang + 0.5) * L},${-Math.sin(ang + 0.5) * L}`}
              stroke={g.color} strokeWidth={0.04} strokeLinecap="round" fill="none" />
            {g.role === 'principal'
              ? <rect x={g.x - 0.3} y={g.y - 0.3} width={0.6} height={0.6} fill="none" stroke={g.color} strokeWidth={0.035} strokeDasharray="0.08 0.07" transform={`rotate(45 ${g.x} ${g.y})`} />
              : <circle cx={g.x} cy={g.y} r={0.3} fill="none" stroke={g.color} strokeWidth={0.035} strokeDasharray="0.08 0.07" />}
            <text x={g.x} y={g.y + 0.1} fontSize={0.26} fill={g.color} textAnchor="middle" fontWeight={700} className="sans">{g.name}</text>
          </g>
        );
      })}

      {/* Vista previa de formación rápida: dónde va a quedar cada uno */}
      {previewSlots.map((g) => {
        const sel = presetSel === g.slot;
        const pick = (e) => { e.stopPropagation(); onPresetSlot(g.slot); };
        return (
          <g key={`prev-${g.id}`} className={`preset-preview${sel ? ' is-sel' : ''}`} data-slot={g.slot} onMouseDown={pick} onTouchStart={pick} style={{ cursor: 'pointer' }}>
            {typeof g.fromX === 'number' && <line x1={g.fromX} y1={g.fromY} x2={g.x} y2={g.y} stroke={g.color} strokeWidth={0.03} strokeDasharray="0.08 0.12" opacity={0.6} pointerEvents="none" />}
            <circle cx={g.x} cy={g.y} r={0.62} fill="transparent" />
            {sel && <circle cx={g.x} cy={g.y} r={0.56} fill="none" stroke="#5eead4" strokeWidth={0.07} className="breathe-sel" />}
            <circle cx={g.x} cy={g.y} r={0.36} fill={g.color} fillOpacity={0.18} stroke={g.color} strokeWidth={0.04} strokeDasharray="0.1 0.07" />
            <text x={g.x} y={g.y + 0.1} fontSize={0.28} fill={g.color} textAnchor="middle" fontWeight={800} className="sans" pointerEvents="none">{g.name}</text>
            <text x={g.x + 0.42} y={g.y - 0.3} fontSize={0.2} fill={sel ? '#5eead4' : '#cfc7e0'} textAnchor="middle" fontWeight={800} className="mono" pointerEvents="none">{g.slot + 1}</text>
          </g>
        );
      })}

      {/* Aviso de cruce cerca de este momento */}
      {crossNow.map((c, i) => (
        <g key={`cross-${i}`} pointerEvents="none" className="cross-ring">
          <circle cx={c.x} cy={c.y} r={0.7} fill="rgba(252,211,77,0.10)" stroke="#fcd34d" strokeWidth={0.04} strokeDasharray="0.12 0.1" />
          <text x={c.x} y={c.y - 0.82} fontSize={0.26} fill="#fcd34d" textAnchor="middle" className="mono" fontWeight={700}>⚠ cruce</text>
        </g>
      ))}

      {renderedDancers.map((d) => {
        if (!d.pos) return null;
        const isPrincipal = d.role === 'principal';
        const r = isPrincipal ? 0.44 : 0.32;
        const isSel = selected?.type === 'dancer' && selected.id === d.id;
        const face = facings[d.id];
        const inGroup = groupIds.includes(d.id);
        return (
          <g key={`d-${d.id}`} className={interactive ? 'dancer-hit' : undefined} data-dancer={d.id}
            onMouseDown={(e) => dancerDown(e, d, false)} onTouchStart={(e) => dancerDown(e, d, true)}
            style={interactive && !recording ? { cursor: tool === 'trazo' ? 'crosshair' : 'grab' } : undefined}>
            {interactive && <circle cx={d.pos.x} cy={d.pos.y} r={Math.max(r + 0.28, 0.62)} fill="transparent" />}
            {presetActive && presetSelDancer === d.id && <circle className="preset-sel-dancer breathe-sel" cx={d.pos.x} cy={d.pos.y} r={r + 0.34} fill="none" stroke="#5eead4" strokeWidth={0.07} pointerEvents="none" />}
            {inGroup && <circle cx={d.pos.x} cy={d.pos.y} r={r + 0.32} fill="rgba(94,234,212,0.10)" stroke="#5eead4" strokeWidth={0.045} strokeDasharray="0.14 0.08" pointerEvents="none" />}
            {typeof face === 'number' && (() => {
              const a = (face * Math.PI) / 180, sp = 0.5, L = r + 0.55;
              const dir = (ang) => [d.pos.x + Math.sin(ang) * L, d.pos.y + Math.cos(ang) * L];
              const p1 = dir(a - sp), p2 = dir(a + sp);
              return <path className="facing-wedge" d={`M ${d.pos.x},${d.pos.y} L ${p1[0]},${p1[1]} A ${L} ${L} 0 0 0 ${p2[0]},${p2[1]} Z`} fill={d.color} opacity={0.28} pointerEvents="none" />;
            })()}
            {isSel && (
              <>
                <circle cx={d.pos.x} cy={d.pos.y} r={r + 0.2} fill="none" stroke={d.color} strokeWidth={0.03} opacity={0.55} strokeDasharray="0.12 0.08" />
                <text x={d.pos.x + r + 0.2} y={d.pos.y - r - 0.05} fontSize={0.22} fill={d.color} className="mono" pointerEvents="none">
                  {d.pos.x.toFixed(1)}·{d.pos.y.toFixed(1)}{d.z > 0 ? `·h${d.z.toFixed(1)}` : ''}
                </text>
              </>
            )}
            {isPrincipal && (
              // Rombo: marca de "principal" — se combina con la forma del cuerpo, no solo el anillo
              <g transform={`rotate(45 ${d.pos.x} ${d.pos.y})`}>
                <rect x={d.pos.x - (r + 0.08) * 0.75} y={d.pos.y - (r + 0.08) * 0.75} width={(r + 0.08) * 1.5} height={(r + 0.08) * 1.5}
                  fill="none" stroke="#c084fc" strokeWidth={0.025} opacity={0.5} />
              </g>
            )}
            {isPrincipal ? (
              <g transform={`rotate(45 ${d.pos.x} ${d.pos.y})`}>
                <rect x={d.pos.x - r * 0.72} y={d.pos.y - r * 0.72} width={r * 1.44} height={r * 1.44}
                  rx={r * 0.18}
                  fill={d.color} stroke="#0a0910" strokeWidth={0.03} opacity={isSel ? 1 : 0.95} className={isSel ? 'breathe-sel' : ''} />
              </g>
            ) : (
              <circle cx={d.pos.x} cy={d.pos.y} r={r} fill={d.color} stroke="#0a0910" strokeWidth={0.03} opacity={0.85} className={isSel ? 'breathe-sel' : ''} />
            )}
            <text x={d.pos.x} y={d.pos.y + 0.13} fontSize={r * 0.95} fill="#0a0910" textAnchor="middle" fontWeight={700} className="sans">{d.name}</text>
          </g>
        );
      })}

      {livePath && livePath.pts.length > 1 && (
        livePath.kind === 'lasso'
          ? <polygon className="live-lasso" points={livePath.pts.map((p) => `${p.gx},${p.gy}`).join(' ')} fill="rgba(94,234,212,0.10)" stroke="#5eead4" strokeWidth={0.05} strokeDasharray="0.15 0.1" pointerEvents="none" />
          : <polyline className="live-trazo" points={livePath.pts.map((p) => `${p.gx},${p.gy}`).join(' ')} fill="none" stroke={livePath.color || '#f472b6'} strokeWidth={0.09} strokeLinecap="round" strokeLinejoin="round" opacity={0.9} pointerEvents="none" />
      )}

      {flashOverlay.map((f, i) => (
        <rect key={i} x={0} y={0} width={gridCols} height={gridRows}
          fill={f.color} opacity={f.intensity * 0.7} style={{ mixBlendMode: 'screen', pointerEvents: 'none' }} />
      ))}
    </svg>
  );
}

function FrontalView({ svgRef, gridCols, gridRows, pad, stageElements, renderedDancers, renderedLights, lights, flashOverlay, selected, screens = [], maxHeight }) {
  // El encuadre se basa SOLO en la altura real del escenario (plataformas/rampas), no en
  // la altura de parrilla de las luces — si no, el escenario se ve diminuto con mucho espacio vacío arriba.
  const maxZ = Math.max(3, ...stageElements.map((e) => e.z), 0);
  const displayZ = maxZ + 1.5;
  const horizonOffset = 1.2;
  const perspective = (y) => {
    const depthNorm = Math.max(0, Math.min(1, y / gridRows));
    const scale = 0.62 + 0.38 * depthNorm;
    const floorY = displayZ - horizonOffset * (1 - depthNorm);
    return { scale, floorY, depthNorm };
  };
  const centerX = gridCols / 2;
  const projX = (x, scale) => centerX + (x - centerX) * scale;

  const items = [];
  stageElements.forEach((e) => items.push({ kind: 'platform', el: e, sortY: e.y + e.d / 2 }));
  (renderedDancers || []).forEach((d) => { if (d.pos) items.push({ kind: 'dancer', d, sortY: d.pos.y }); });
  items.sort((a, b) => a.sortY - b.sortY);

  const spots = (renderedLights || []).filter((l) => l.type === 'spot' && l.pos && l.intensity > 3);
  const lasers = (renderedLights || []).filter((l) => l.type === 'laser' && l.pos && l.intensity > 3);

  return (
    <svg ref={svgRef}
      viewBox={`${-pad - 0.5} ${-pad} ${gridCols + pad * 2 + 0.5} ${displayZ + pad * 2 + 0.5}`}
      style={{ width: '100%', maxHeight, display: 'block', background: '#0a0910', border: '1px solid #272238', touchAction: 'none' }}>
      <defs>
        <linearGradient id="backwall" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#141420" />
          <stop offset="100%" stopColor="#0a0910" />
        </linearGradient>
        {spots.map((l) => (
          <linearGradient key={`beam-${l.id}`} id={`beam-${l.id}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={l.color} stopOpacity={0.65 * (l.intensity / 100)} />
            <stop offset="100%" stopColor={l.color} stopOpacity={0.1 * (l.intensity / 100)} />
          </linearGradient>
        ))}
      </defs>
      <rect x={-pad} y={-pad} width={gridCols + pad * 2} height={displayZ - horizonOffset + pad} fill="url(#backwall)" />

      {screens.map((sc) => {
        const isCorner = sc.side === 'front-left' || sc.side === 'front-right';
        const p0 = perspective(sc.side === 'back' ? 0 : isCorner ? gridRows : gridRows / 2);
        let sx1, sx2;
        if (sc.side === 'back') {
          const half = Math.min(sc.width, gridCols) / 2;
          sx1 = projX(gridCols / 2 - half, p0.scale);
          sx2 = projX(gridCols / 2 + half, p0.scale);
        } else if (sc.side === 'left') {
          sx1 = projX(-0.3, p0.scale); sx2 = projX(-0.1, p0.scale);
        } else if (sc.side === 'right') {
          sx1 = projX(gridCols + 0.1, p0.scale); sx2 = projX(gridCols + 0.3, p0.scale);
        } else if (sc.side === 'front-left') {
          // Esquina angulada mirando al público: se ve más ancha porque está de frente a cámara
          sx1 = projX(-1.6, p0.scale); sx2 = projX(0.4, p0.scale);
        } else {
          sx1 = projX(gridCols - 0.4, p0.scale); sx2 = projX(gridCols + 1.6, p0.scale);
        }
        const topY = p0.floorY - sc.height * p0.scale;
        return (
          <g key={sc.id} style={{ mixBlendMode: 'screen' }}>
            <rect x={Math.min(sx1, sx2)} y={topY} width={Math.abs(sx2 - sx1)} height={p0.floorY - topY}
              fill="#7dd3fc" opacity={0.28} stroke="#7dd3fc" strokeWidth={0.02} />
          </g>
        );
      })}


      {/* Height ticks */}
      {Array.from({ length: Math.ceil(displayZ) + 1 }, (_, i) => {
        if (i > displayZ) return null;
        return (
          <g key={i}>
            <line x1={-0.15} y1={displayZ - i} x2={-0.05} y2={displayZ - i} stroke="#57516c" strokeWidth={0.02} />
            <text x={-0.2} y={displayZ - i + 0.1} fontSize={0.28} fill="#6f688a" className="mono" textAnchor="end">{i}u</text>
          </g>
        );
      })}

      {/* Piso: relleno sólido para que se vea como superficie, no solo líneas flotando */}
      {(() => {
        const top = perspective(0), bot = perspective(gridRows);
        const x1t = projX(0, top.scale), x2t = projX(gridCols, top.scale);
        const x1b = projX(0, bot.scale), x2b = projX(gridCols, bot.scale);
        return <polygon points={`${x1t},${top.floorY} ${x2t},${top.floorY} ${x2b},${bot.floorY} ${x1b},${bot.floorY}`} fill="#1a1628" />;
      })()}
      {/* Floor grid */}
      {Array.from({ length: gridRows + 1 }, (_, i) => {
        const { floorY, scale } = perspective(i);
        const x1 = projX(0, scale);
        const x2 = projX(gridCols, scale);
        const boundary = (i === 0 || i === gridRows);
        return <line key={`fg${i}`} x1={x1} y1={floorY} x2={x2} y2={floorY}
          stroke={boundary ? '#8a83a0' : '#3a3350'} strokeWidth={boundary ? 0.02 : 0.012} opacity={i === 0 ? 0.8 : 0.6} />;
      })}
      {Array.from({ length: Math.floor(gridCols / 4) + 1 }, (_, i) => {
        const gx = i * 4;
        const top = perspective(0);
        const bot = perspective(gridRows);
        return <line key={`fv${i}`}
          x1={projX(gx, top.scale)} y1={top.floorY}
          x2={projX(gx, bot.scale)} y2={bot.floorY}
          stroke="#3a3350" strokeWidth={0.012} opacity={0.6} />;
      })}

      <text x={gridCols / 2} y={displayZ + 0.55} fontSize={0.32} fill="#c084fc" textAnchor="middle" className="mono" style={{ letterSpacing: '0.25em' }}>▼ PÚBLICO</text>
      <text x={0} y={displayZ + 0.55} fontSize={0.25} fill="#6f688a" className="mono" style={{ letterSpacing: '0.15em' }}>← público izq.</text>
      <text x={gridCols} y={displayZ + 0.55} fontSize={0.25} fill="#6f688a" className="mono" textAnchor="end" style={{ letterSpacing: '0.15em' }}>público der. →</text>

      {/* SPOT BEAMS — render before dancers so dancers stand IN the light */}
      <g style={{ mixBlendMode: 'screen' }}>
        {spots.map((l) => {
          const p = perspective(l.pos.y);
          const px = projX(l.pos.x, p.scale);
          const rig = l.rigHeight || 6;
          const topY = p.floorY - rig * p.scale;
          const botY = p.floorY;
          const rad = l.radius * p.scale;
          return (
            <g key={`beam-${l.id}`}>
              <polygon points={`${px - 0.1 * p.scale},${topY} ${px + 0.1 * p.scale},${topY} ${px + rad},${botY} ${px - rad},${botY}`}
                fill={`url(#beam-${l.id})`} />
              <ellipse cx={px} cy={botY} rx={rad} ry={rad * 0.18} fill={l.color} opacity={(l.intensity / 100) * 0.75} />
            </g>
          );
        })}
        {/* LASER BEAMS */}
        {lasers.map((l) => {
          const originP = perspective(l.originY);
          const endP = perspective(l.pos.y);
          const oZ = l.originZ || 4;
          const oScreenX = projX(l.originX, originP.scale);
          const oScreenY = originP.floorY - oZ * originP.scale;
          const eScreenX = projX(l.pos.x, endP.scale);
          const eScreenY = endP.floorY;
          const op = l.intensity / 100;
          return (
            <g key={`las-${l.id}`}>
              <line x1={oScreenX} y1={oScreenY} x2={eScreenX} y2={eScreenY} stroke={l.color} strokeWidth={0.15} opacity={op * 0.25} strokeLinecap="round" />
              <line x1={oScreenX} y1={oScreenY} x2={eScreenX} y2={eScreenY} stroke={l.color} strokeWidth={0.03} opacity={op * 0.95} strokeLinecap="round" />
              <circle cx={eScreenX} cy={eScreenY} r={0.15} fill={l.color} opacity={op} />
            </g>
          );
        })}
      </g>
      {/* Rig source markers (not blended) */}
      {spots.map((l) => {
        const p = perspective(l.pos.y);
        const px = projX(l.pos.x, p.scale);
        const rig = l.rigHeight || 6;
        const topY = p.floorY - rig * p.scale;
        return <circle key={`rig-${l.id}`} cx={px} cy={topY} r={0.1 * p.scale} fill={l.color} opacity={l.intensity / 100} />;
      })}
      {lasers.map((l) => {
        const originP = perspective(l.originY);
        const oZ = l.originZ || 4;
        const oScreenX = projX(l.originX, originP.scale);
        const oScreenY = originP.floorY - oZ * originP.scale;
        return <circle key={`lorig-${l.id}`} cx={oScreenX} cy={oScreenY} r={0.15} fill={l.color} opacity={0.85} />;
      })}

      {/* Painter's sorted items */}
      {items.map((it, idx) => {
        if (it.kind === 'platform') {
          const e = it.el;
          const isSel = selected?.type === 'stage' && selected.id === e.id;
          const bright = 18 + Math.min(e.z * 12, 40);
          const brightTop = bright + 10;
          const brightSide = bright - 4;
          const rad = ((e.rot || 0) * Math.PI) / 180;
          const cos = Math.cos(rad), sin = Math.sin(rad);
          const ecx = e.x + e.w / 2, ecy = e.y + e.d / 2;
          const toWorld = (lx, ly) => ({ x: ecx + lx * cos - ly * sin, y: ecy + lx * sin + ly * cos });
          // 4 esquinas locales en el mismo orden que usa "SUBE HACIA": NW(back-left), NE(back-right), SE(front-right), SW(front-left)
          const localCorners = [
            { x: -e.w / 2, y: -e.d / 2 }, { x: e.w / 2, y: -e.d / 2 },
            { x: e.w / 2, y: e.d / 2 }, { x: -e.w / 2, y: e.d / 2 },
          ];
          const edges = [[0, 1], [1, 2], [2, 3], [3, 0]];

          if (e.type === 'ramp') {
            let hNW = e.z, hNE = e.z, hSE = e.z, hSW = e.z;
            if (e.dir === 'N') { hNW = e.z; hNE = e.z; hSE = 0; hSW = 0; }
            else if (e.dir === 'S') { hNW = 0; hNE = 0; hSE = e.z; hSW = e.z; }
            else if (e.dir === 'W') { hNW = e.z; hSW = e.z; hNE = 0; hSE = 0; }
            else if (e.dir === 'E') { hNW = 0; hSW = 0; hNE = e.z; hSE = e.z; }
            const heights = [hNW, hNE, hSE, hSW];
            const world = localCorners.map((c) => toWorld(c.x, c.y));
            const corners = world.map((c, i) => {
              const p = perspective(c.y);
              return { sx: projX(c.x, p.scale), floorY: p.floorY, topY: p.floorY - heights[i] * p.scale, y: c.y };
            });
            const edgeDepth = edges.map(([a, b]) => (corners[a].y + corners[b].y) / 2);
            const visibleEdges = [0, 1, 2, 3].sort((a, b) => edgeDepth[b] - edgeDepth[a]).slice(0, 2);
            const topPts = corners.map((c) => `${c.sx},${c.topY}`).join(' ');
            return (
              <g key={idx}>
                {visibleEdges.map((ei, i) => {
                  const [a, b] = edges[ei];
                  const face = `${corners[a].sx},${corners[a].topY} ${corners[b].sx},${corners[b].topY} ${corners[b].sx},${corners[b].floorY} ${corners[a].sx},${corners[a].floorY}`;
                  return <polygon key={ei} points={face} fill={`hsl(268, 18%, ${i === 0 ? bright : brightSide}%)`} stroke={isSel ? '#c084fc' : '#57516c'} strokeWidth={isSel ? 0.04 : 0.015} />;
                })}
                <polygon points={topPts} fill={`hsl(268, 22%, ${brightTop}%)`} stroke={isSel ? '#c084fc' : '#4a3d78'} strokeWidth={isSel ? 0.04 : 0.02} />
                <text x={(corners[2].sx + corners[3].sx) / 2} y={(corners[2].topY + corners[3].topY) / 2 + 0.25} fontSize={0.25} fill="#c084fc" className="mono" textAnchor="middle" opacity={0.75}>{e.name} ↗</text>
              </g>
            );
          }

          if (e.type === 'stairs') {
            const n = Math.max(2, e.steps || 6);
            const vertical = e.dir === 'N' || e.dir === 'S';
            const reversed = e.dir === 'N' || e.dir === 'W';
            const stepEls = [];
            for (let i = 0; i < n; i++) {
              const si = reversed ? n - 1 - i : i;
              const stepZ = e.z * ((i + 1) / n);
              const stepBright = 16 + (i / (n - 1)) * 28;
              let lx0, lx1, ly0, ly1;
              if (vertical) {
                const t0 = si / n, t1 = (si + 1) / n;
                lx0 = -e.w / 2; lx1 = e.w / 2; ly0 = -e.d / 2 + t0 * e.d; ly1 = -e.d / 2 + t1 * e.d;
              } else {
                const t0 = si / n, t1 = (si + 1) / n;
                ly0 = -e.d / 2; ly1 = e.d / 2; lx0 = -e.w / 2 + t0 * e.w; lx1 = -e.w / 2 + t1 * e.w;
              }
              const corners4 = [toWorld(lx0, ly0), toWorld(lx1, ly0), toWorld(lx1, ly1), toWorld(lx0, ly1)];
              const proj = corners4.map((c) => {
                const p = perspective(c.y);
                return { sx: projX(c.x, p.scale), floorY: p.floorY, topY: p.floorY - stepZ * p.scale, y: c.y };
              });
              const edgeDepth = edges.map(([a, b]) => (proj[a].y + proj[b].y) / 2);
              const [a, b] = edges[[0, 1, 2, 3].sort((x, y2) => edgeDepth[y2] - edgeDepth[x])[0]];
              const face = `${proj[a].sx},${proj[a].topY} ${proj[b].sx},${proj[b].topY} ${proj[b].sx},${proj[b].floorY} ${proj[a].sx},${proj[a].floorY}`;
              const topPts = proj.map((c) => `${c.sx},${c.topY}`).join(' ');
              stepEls.push(
                <g key={i}>
                  <polygon points={face} fill={`hsl(268, 19%, ${stepBright}%)`} stroke="#57516c" strokeWidth={0.015} />
                  <polygon points={topPts} fill={`hsl(268, 22%, ${stepBright + 8}%)`} stroke="#4a3d78" strokeWidth={0.015} />
                </g>
              );
            }
            return <g key={idx}>{stepEls}{<text x={projX(ecx, perspective(ecy).scale)} y={perspective(e.y).floorY - e.z * perspective(e.y).scale - 0.15} fontSize={0.25} fill="#c084fc" className="mono" textAnchor="middle" opacity={0.75}>{e.name} ☰</text>}</g>;
          }

          // Plataforma normal (caja lisa)
          if (e.rot) {
            const world = localCorners.map((c) => toWorld(c.x, c.y));
            const proj = world.map((c) => {
              const p = perspective(c.y);
              return { sx: projX(c.x, p.scale), floorY: p.floorY, topY: p.floorY - e.z * p.scale, y: c.y };
            });
            const edgeDepth = edges.map(([a, b]) => (proj[a].y + proj[b].y) / 2);
            const visibleEdges = [0, 1, 2, 3].sort((a, b) => edgeDepth[b] - edgeDepth[a]).slice(0, 2);
            const topPoints = proj.map((p) => `${p.sx},${p.topY}`).join(' ');
            return (
              <g key={idx}>
                {visibleEdges.map((ei, i) => {
                  const [a, b] = edges[ei];
                  const face = `${proj[a].sx},${proj[a].topY} ${proj[b].sx},${proj[b].topY} ${proj[b].sx},${proj[b].floorY} ${proj[a].sx},${proj[a].floorY}`;
                  const shade = i === visibleEdges.length - 1 ? bright : brightSide;
                  return <polygon key={ei} points={face} fill={`hsl(268, 19%, ${shade}%)`} stroke={isSel ? '#c084fc' : '#57516c'} strokeWidth={isSel ? 0.04 : 0.015} />;
                })}
                <polygon points={topPoints} fill={`hsl(268, 22%, ${brightTop}%)`} stroke={isSel ? '#c084fc' : '#4a3d78'} strokeWidth={isSel ? 0.04 : 0.02} />
                <text x={(proj[2].sx + proj[3].sx) / 2} y={(proj[2].topY + proj[3].topY) / 2 + 0.25} fontSize={0.25} fill="#c084fc" className="mono" textAnchor="middle" opacity={0.75}>{e.name}</text>
              </g>
            );
          }

          const backP = perspective(e.y);
          const frontP = perspective(e.y + e.d);
          const backLeftX = projX(e.x, backP.scale);
          const backRightX = projX(e.x + e.w, backP.scale);
          const frontLeftX = projX(e.x, frontP.scale);
          const frontRightX = projX(e.x + e.w, frontP.scale);
          const backFloorY = backP.floorY;
          const frontFloorY = frontP.floorY;
          const backTopY = backP.floorY - e.z * backP.scale;
          const frontTopY = frontP.floorY - e.z * frontP.scale;
          const frontFace = `${frontLeftX},${frontTopY} ${frontRightX},${frontTopY} ${frontRightX},${frontFloorY} ${frontLeftX},${frontFloorY}`;
          const topFace = `${backLeftX},${backTopY} ${backRightX},${backTopY} ${frontRightX},${frontTopY} ${frontLeftX},${frontTopY}`;
          const leftFace = `${backLeftX},${backTopY} ${frontLeftX},${frontTopY} ${frontLeftX},${frontFloorY} ${backLeftX},${backFloorY}`;
          const rightFace = `${backRightX},${backTopY} ${frontRightX},${frontTopY} ${frontRightX},${frontFloorY} ${backRightX},${backFloorY}`;
          return (
            <g key={idx}>
              <polygon points={frontFace} fill={`hsl(268, 20%, ${bright}%)`} stroke={isSel ? '#c084fc' : '#57516c'} strokeWidth={isSel ? 0.04 : 0.02} />
              <polygon points={leftFace} fill={`hsl(268, 18%, ${brightSide}%)`} stroke="#57516c" strokeWidth={0.015} />
              <polygon points={rightFace} fill={`hsl(268, 18%, ${brightSide - 2}%)`} stroke="#57516c" strokeWidth={0.015} />
              <polygon points={topFace} fill={`hsl(268, 22%, ${brightTop}%)`} stroke={isSel ? '#c084fc' : '#4a3d78'} strokeWidth={isSel ? 0.04 : 0.02} />
              <text x={(frontLeftX + frontRightX) / 2} y={frontTopY + 0.3 * frontP.scale} fontSize={0.26 * frontP.scale} fill="#f2e9db" className="mono" textAnchor="middle" opacity={0.65}>{e.name}</text>
              <text x={(frontLeftX + frontRightX) / 2} y={(frontTopY + frontFloorY) / 2 + 0.15} fontSize={0.4 * frontP.scale} fill="#c084fc" className="mono" textAnchor="middle" fontWeight={700}>{e.z.toFixed(1)}m</text>
            </g>
          );
        }
        const d = it.d;
        const p = perspective(d.pos.y);
        const sx = projX(d.pos.x, p.scale);
        const feetY = p.floorY - d.z * p.scale;
        const isPrincipal = d.role === 'principal';
        const bodyH = (isPrincipal ? 1.7 : 1.55) * p.scale;
        const headR = (isPrincipal ? 0.22 : 0.18) * p.scale;
        const bodyW = (isPrincipal ? 0.42 : 0.34) * p.scale;
        const headY = feetY - bodyH + headR;
        const bodyTopY = headY + headR * 0.9;
        const isSel = selected?.type === 'dancer' && selected.id === d.id;
        return (
          <g key={idx} opacity={isPrincipal ? 1 : 0.9}>
            <ellipse cx={sx} cy={p.floorY} rx={bodyW * 0.7} ry={0.08 * p.scale} fill="#000" opacity={0.4} />
            <rect x={sx - bodyW / 2} y={bodyTopY} width={bodyW} height={bodyH - headR * 1.9} fill={d.color} opacity={0.85} rx={bodyW * 0.25} />
            <circle cx={sx} cy={headY} r={headR} fill={d.color} stroke="#0a0910" strokeWidth={0.015} />
            <text x={sx} y={headY + 0.05 * p.scale} fontSize={headR * 1.1} fill="#0a0910" textAnchor="middle" fontWeight={700} className="sans">{d.name}</text>
            {isSel && (
              <>
                <rect x={sx - bodyW / 2 - 0.08} y={headY - headR - 0.08} width={bodyW + 0.16} height={bodyH + 0.16} fill="none" stroke={d.color} strokeWidth={0.02} strokeDasharray="0.12 0.08" rx={0.05} />
                <text x={sx + bodyW / 2 + 0.15} y={headY} fontSize={0.22} fill={d.color} className="mono">h{d.z.toFixed(1)}</text>
              </>
            )}
            {isPrincipal && (
              <text x={sx} y={headY - headR - 0.1} fontSize={0.3 * p.scale} fill="#c084fc" textAnchor="middle">★</text>
            )}
          </g>
        );
      })}

      {flashOverlay.map((f, i) => (
        <rect key={i} x={-pad} y={-pad} width={gridCols + pad * 2} height={displayZ + pad * 2}
          fill={f.color} opacity={f.intensity * 0.75} style={{ mixBlendMode: 'screen', pointerEvents: 'none' }} />
      ))}
    </svg>
  );
}

// ================ VISTA LIBRE (orbital, ángulo configurable) ================

function projectFree(x, y, z, azimuthDeg, elevationDeg, cx, cy) {
  const az = (azimuthDeg * Math.PI) / 180;
  const el = (elevationDeg * Math.PI) / 180;
  const dx = x - cx, dy = y - cy;
  const rx = dx * Math.cos(az) - dy * Math.sin(az);
  const rz = dx * Math.sin(az) + dy * Math.cos(az);
  const sx = rx;
  const sy = -z * Math.cos(el) + rz * Math.sin(el);
  const depth = rz * Math.cos(el) + z * Math.sin(el);
  return { sx, sy, depth };
}

function FreeView({ gridCols, gridRows, stageElements, renderedDancers, renderedLights, lights, flashOverlay, selected, screens = [], azimuth, elevation, setAzimuth, setElevation, onSelectStageElement = () => {}, onMoveStageElement = () => {}, onBeginStageEdit = () => {}, maxHeight }) {
  const svgWrapRef = useRef(null);
  const dragRef = useRef(null);
  const activeDragCleanupRef = useRef(null);
  useEffect(() => {
    return () => { if (activeDragCleanupRef.current) activeDragCleanupRef.current(); };
  }, []);
  const cx = gridCols / 2, cy = gridRows / 2;
  // El encuadre se basa SOLO en la altura real del escenario (plataformas/rampas), no en
  // la altura de parrilla de las luces — evita que la cámara se abra de más y todo se vea chico.
  const maxZ = Math.max(3, ...stageElements.map((e) => e.z), 0);

  const P = (x, y, z) => projectFree(x, y, z, azimuth, elevation, cx, cy);

  // Escala/encuadre: proyectamos las 8 esquinas del volumen del escenario para fijar el viewBox
  const boundsPts = [];
  [0, gridCols].forEach((x) => [0, gridRows].forEach((y) => [0, maxZ].forEach((z) => boundsPts.push(P(x, y, z)))));
  const minSx = Math.min(...boundsPts.map((p) => p.sx)), maxSx = Math.max(...boundsPts.map((p) => p.sx));
  const minSy = Math.min(...boundsPts.map((p) => p.sy)), maxSy = Math.max(...boundsPts.map((p) => p.sy));
  const vbPad = Math.max(maxSx - minSx, maxSy - minSy) * 0.15 + 0.5;
  const vbX = minSx - vbPad, vbY = minSy - vbPad;
  const vbW = (maxSx - minSx) + vbPad * 2, vbH = (maxSy - minSy) + vbPad * 2;

  const onPointerDown = (e) => {
    dragRef.current = { x: e.clientX, y: e.clientY, az: azimuth, el: elevation };
  };
  const onPointerMove = (e) => {
    if (!dragRef.current) return;
    const dx = e.clientX - dragRef.current.x;
    const dy = e.clientY - dragRef.current.y;
    setAzimuth((dragRef.current.az - dx * 0.4 + 360) % 360);
    setElevation(Math.max(5, Math.min(85, dragRef.current.el + dy * 0.3)));
  };
  const onPointerUp = () => { dragRef.current = null; };

  // Inversa de projectFree: dado un click en pantalla, encuentra el punto (x,y) del PISO
  // (z=0) que se proyectaría ahí, para poder arrastrar plataformas por el suelo en 3D.
  const screenToGround = (clientX, clientY) => {
    const svg = svgWrapRef.current;
    if (!svg) return null;
    const pt = svg.createSVGPoint();
    pt.x = clientX; pt.y = clientY;
    const ctm = svg.getScreenCTM();
    if (!ctm) return null;
    const cur = pt.matrixTransform(ctm.inverse());
    const azRad = (azimuth * Math.PI) / 180;
    const elRad = (elevation * Math.PI) / 180;
    const sinEl = Math.sin(elRad) || 0.001;
    const rz = cur.y / sinEl;
    const dx = Math.cos(azRad) * cur.x + Math.sin(azRad) * rz;
    const dy = -Math.sin(azRad) * cur.x + Math.cos(azRad) * rz;
    return { x: cx + dx, y: cy + dy };
  };

  const startPlatformMove = (e, el) => {
    e.stopPropagation();
    onSelectStageElement(el.id);
    onBeginStageEdit();
    const start = screenToGround(e.clientX, e.clientY);
    if (!start) return;
    const orig = { x: el.x, y: el.y };
    const onMove = (ev) => {
      const p = screenToGround(ev.clientX, ev.clientY);
      if (!p) return;
      const dx = p.x - start.x, dy = p.y - start.y;
      onMoveStageElement(el.id, Math.max(0, orig.x + dx), Math.max(0, orig.y + dy));
    };
    const onUp = () => { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); activeDragCleanupRef.current = null; };
    activeDragCleanupRef.current = onUp;
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };
  const startPlatformTouchMove = (e, el) => {
    e.stopPropagation();
    if (e.touches.length === 0) return;
    onSelectStageElement(el.id);
    onBeginStageEdit();
    const start = screenToGround(e.touches[0].clientX, e.touches[0].clientY);
    if (!start) return;
    const orig = { x: el.x, y: el.y };
    const onMove = (ev) => {
      if (ev.touches.length === 0) return;
      ev.preventDefault();
      const p = screenToGround(ev.touches[0].clientX, ev.touches[0].clientY);
      if (!p) return;
      const dx = p.x - start.x, dy = p.y - start.y;
      onMoveStageElement(el.id, Math.max(0, orig.x + dx), Math.max(0, orig.y + dy));
    };
    const onEnd = () => { window.removeEventListener('touchmove', onMove); window.removeEventListener('touchend', onEnd); activeDragCleanupRef.current = null; };
    activeDragCleanupRef.current = onEnd;
    window.addEventListener('touchmove', onMove, { passive: false });
    window.addEventListener('touchend', onEnd);
  };

  const items = [];
  stageElements.forEach((e) => {
    const centerP = P(e.x + e.w / 2, e.y + e.d / 2, e.z / 2);
    items.push({ kind: 'platform', el: e, depth: centerP.depth });
  });
  (renderedDancers || []).forEach((d) => {
    if (!d.pos) return;
    const p = P(d.pos.x, d.pos.y, d.z + 0.8);
    items.push({ kind: 'dancer', d, depth: p.depth });
  });
  const spots = (renderedLights || []).filter((l) => l.type === 'spot' && l.pos && l.intensity > 3);
  const lasers = (renderedLights || []).filter((l) => l.type === 'laser' && l.pos && l.intensity > 3);
  items.sort((a, b) => a.depth - b.depth);

  return (
    <div>
      <svg ref={svgWrapRef}
        viewBox={`${vbX} ${vbY} ${vbW} ${vbH}`}
        onMouseDown={onPointerDown} onMouseMove={onPointerMove} onMouseUp={onPointerUp} onMouseLeave={onPointerUp}
        onTouchStart={(e) => { if (e.touches.length > 0) dragRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY, az: azimuth, el: elevation }; }}
        onTouchMove={(e) => {
          if (!dragRef.current || e.touches.length === 0) return;
          e.preventDefault();
          const dx = e.touches[0].clientX - dragRef.current.x;
          const dy = e.touches[0].clientY - dragRef.current.y;
          setAzimuth((dragRef.current.az - dx * 0.4 + 360) % 360);
          setElevation(Math.max(5, Math.min(85, dragRef.current.el + dy * 0.3)));
        }}
        onTouchEnd={onPointerUp}
        style={{ width: '100%', maxHeight, display: 'block', background: '#0a0910', border: '1px solid #272238', cursor: 'grab', touchAction: 'none' }}>

        {/* Piso */}
        {/* Piso: relleno sólido primero, así se ve como superficie y no solo líneas flotando */}
        {(() => {
          const c1 = P(0, 0, 0), c2 = P(gridCols, 0, 0), c3 = P(gridCols, gridRows, 0), c4 = P(0, gridRows, 0);
          return <polygon points={`${c1.sx},${c1.sy} ${c2.sx},${c2.sy} ${c3.sx},${c3.sy} ${c4.sx},${c4.sy}`} fill="#1a1628" />;
        })()}
        {Array.from({ length: gridRows + 1 }, (_, i) => {
          const a = P(0, i, 0), b = P(gridCols, i, 0);
          return <line key={`fr${i}`} x1={a.sx} y1={a.sy} x2={b.sx} y2={b.sy} stroke={i % 4 === 0 ? '#8a83a0' : '#3a3350'} strokeWidth={0.02} opacity={0.7} />;
        })}
        {Array.from({ length: gridCols + 1 }, (_, i) => {
          const a = P(i, 0, 0), b = P(i, gridRows, 0);
          return <line key={`fc${i}`} x1={a.sx} y1={a.sy} x2={b.sx} y2={b.sy} stroke={i % 4 === 0 ? '#8a83a0' : '#3a3350'} strokeWidth={0.02} opacity={0.7} />;
        })}

        {/* Pantallas */}
        {screens.map((sc) => {
          let p1, p2, p3, p4;
          if (sc.side === 'back') {
            const half = Math.min(sc.width, gridCols) / 2;
            p1 = P(cx - half, 0, 0); p2 = P(cx + half, 0, 0);
            p3 = P(cx + half, 0, sc.height); p4 = P(cx - half, 0, sc.height);
          } else if (sc.side === 'left') {
            const half = Math.min(sc.width, gridRows) / 2;
            p1 = P(0, cy - half, 0); p2 = P(0, cy + half, 0);
            p3 = P(0, cy + half, sc.height); p4 = P(0, cy - half, sc.height);
          } else if (sc.side === 'right') {
            const half = Math.min(sc.width, gridRows) / 2;
            p1 = P(gridCols, cy - half, 0); p2 = P(gridCols, cy + half, 0);
            p3 = P(gridCols, cy + half, sc.height); p4 = P(gridCols, cy - half, sc.height);
          } else {
            // Esquina angulada mirando al público, como un IMAG de concierto real (45°)
            const half = Math.min(sc.width, Math.max(gridCols, gridRows)) / 2;
            const isLeft = sc.side === 'front-left';
            const ax = isLeft ? -0.5 : gridCols + 0.5, ay = gridRows + 0.5;
            const dx = isLeft ? 0.707 : -0.707, dy = -0.707;
            const gx1 = ax - dx * half, gy1 = ay - dy * half;
            const gx2 = ax + dx * half, gy2 = ay + dy * half;
            p1 = P(gx1, gy1, 0); p2 = P(gx2, gy2, 0);
            p3 = P(gx2, gy2, sc.height); p4 = P(gx1, gy1, sc.height);
          }
          return (
            <polygon key={sc.id} points={`${p1.sx},${p1.sy} ${p2.sx},${p2.sy} ${p3.sx},${p3.sy} ${p4.sx},${p4.sy}`}
              fill="#7dd3fc" opacity={0.25} stroke="#7dd3fc" strokeWidth={0.02} style={{ mixBlendMode: 'screen' }} />
          );
        })}

        {/* Ítems ordenados por profundidad (pintor) */}
        {items.map((it, idx) => {
          if (it.kind === 'platform') {
            const e = it.el;
            const isSel = selected?.type === 'stage' && selected.id === e.id;
            const ecx = e.x + e.w / 2, ecy = e.y + e.d / 2;
            const rad = ((e.rot || 0) * Math.PI) / 180;
            const cos = Math.cos(rad), sin = Math.sin(rad);
            const toWorld = (lx, ly) => ({ x: ecx + lx * cos - ly * sin, y: ecy + lx * sin + ly * cos });

            if (e.type === 'ramp') {
              let hNW = e.z, hNE = e.z, hSE = e.z, hSW = e.z;
              if (e.dir === 'N') { hNW = e.z; hNE = e.z; hSE = 0; hSW = 0; }
              else if (e.dir === 'S') { hNW = 0; hNE = 0; hSE = e.z; hSW = e.z; }
              else if (e.dir === 'W') { hNW = e.z; hSW = e.z; hNE = 0; hSE = 0; }
              else if (e.dir === 'E') { hNW = 0; hSW = 0; hNE = e.z; hSE = e.z; }
              const heights = [hNW, hNE, hSE, hSW];
              const local = [{ x: -e.w / 2, y: -e.d / 2 }, { x: e.w / 2, y: -e.d / 2 }, { x: e.w / 2, y: e.d / 2 }, { x: -e.w / 2, y: e.d / 2 }];
              const world = local.map((c) => toWorld(c.x, c.y));
              const bottom = world.map((c) => P(c.x, c.y, 0));
              const top = world.map((c, i) => P(c.x, c.y, heights[i]));
              const topPts = top.map((p) => `${p.sx},${p.sy}`).join(' ');
              const edgesR = [[0, 1], [1, 2], [2, 3], [3, 0]];
              const edgeDepth = edgesR.map(([a, b]) => (bottom[a].depth + bottom[b].depth) / 2);
              const visibleEdges = [0, 1, 2, 3].sort((a, b) => edgeDepth[b] - edgeDepth[a]).slice(0, 2);
              return (
                <g key={idx} style={{ cursor: 'move' }}
                  onMouseDown={(evt) => startPlatformMove(evt, e)}
                  onTouchStart={(evt) => startPlatformTouchMove(evt, e)}>
                  {visibleEdges.map((ei, i) => {
                    const [a, b] = edgesR[ei];
                    const face = `${top[a].sx},${top[a].sy} ${top[b].sx},${top[b].sy} ${bottom[b].sx},${bottom[b].sy} ${bottom[a].sx},${bottom[a].sy}`;
                    return <polygon key={ei} points={face} fill={`hsl(268, 18%, ${18 + Math.min(e.z * 12, 40) - 4 - i * 3}%)`} stroke={isSel ? '#c084fc' : '#57516c'} strokeWidth={isSel ? 0.04 : 0.015} />;
                  })}
                  <polygon points={topPts} fill={`hsl(268, 22%, ${18 + Math.min(e.z * 12, 40) + 10}%)`} stroke={isSel ? '#c084fc' : '#4a3d78'} strokeWidth={isSel ? 0.04 : 0.02} />
                  <text x={(top[2].sx + top[3].sx) / 2} y={(top[2].sy + top[3].sy) / 2} fontSize={0.28} fill="#c084fc" className="mono" textAnchor="middle" opacity={0.8}>{e.name} ↗</text>
                </g>
              );
            }

            if (e.type === 'stairs') {
              const n = Math.max(2, e.steps || 6);
              const vertical = e.dir === 'N' || e.dir === 'S';
              const reversed = e.dir === 'N' || e.dir === 'W';
              const stepEls = [];
              for (let i = 0; i < n; i++) {
                const si = reversed ? n - 1 - i : i;
                const stepZ = e.z * ((i + 1) / n);
                const stepBright = 16 + (i / (n - 1)) * 28;
                let lx0, lx1, ly0, ly1;
                if (vertical) {
                  const t0 = si / n, t1 = (si + 1) / n;
                  lx0 = -e.w / 2; lx1 = e.w / 2; ly0 = -e.d / 2 + t0 * e.d; ly1 = -e.d / 2 + t1 * e.d;
                } else {
                  const t0 = si / n, t1 = (si + 1) / n;
                  ly0 = -e.d / 2; ly1 = e.d / 2; lx0 = -e.w / 2 + t0 * e.w; lx1 = -e.w / 2 + t1 * e.w;
                }
                const corners = [toWorld(lx0, ly0), toWorld(lx1, ly0), toWorld(lx1, ly1), toWorld(lx0, ly1)];
                const bottom = corners.map((c) => P(c.x, c.y, 0));
                const top = corners.map((c) => P(c.x, c.y, stepZ));
                const topPts = top.map((p) => `${p.sx},${p.sy}`).join(' ');
                const edges = [[0, 1], [1, 2], [2, 3], [3, 0]];
                const edgeDepth = edges.map(([a, b]) => (bottom[a].depth + bottom[b].depth) / 2);
                const frontEdge = edges[[0, 1, 2, 3].sort((a, b) => edgeDepth[b] - edgeDepth[a])[0]];
                const [a, b] = frontEdge;
                const face = `${top[a].sx},${top[a].sy} ${top[b].sx},${top[b].sy} ${bottom[b].sx},${bottom[b].sy} ${bottom[a].sx},${bottom[a].sy}`;
                stepEls.push(
                  <g key={i}>
                    <polygon points={face} fill={`hsl(268, 19%, ${stepBright}%)`} stroke="#57516c" strokeWidth={0.015} />
                    <polygon points={topPts} fill={`hsl(268, 22%, ${stepBright + 8}%)`} stroke="#4a3d78" strokeWidth={0.015} />
                  </g>
                );
              }
              return (
                <g key={idx} style={{ cursor: 'move' }}
                  onMouseDown={(evt) => startPlatformMove(evt, e)}
                  onTouchStart={(evt) => startPlatformTouchMove(evt, e)}>
                  {stepEls}
                </g>
              );
            }

            const local = [{ x: -e.w / 2, y: -e.d / 2 }, { x: e.w / 2, y: -e.d / 2 }, { x: e.w / 2, y: e.d / 2 }, { x: -e.w / 2, y: e.d / 2 }];
            const world = local.map((c) => toWorld(c.x, c.y));
            const bottom = world.map((c) => P(c.x, c.y, 0));
            const top = world.map((c) => P(c.x, c.y, e.z));
            const bright = 18 + Math.min(e.z * 12, 40);
            const topPts = top.map((p) => `${p.sx},${p.sy}`).join(' ');
            const edges = [[0, 1], [1, 2], [2, 3], [3, 0]];
            const edgeDepth = edges.map(([a, b]) => (bottom[a].depth + bottom[b].depth) / 2);
            const visibleEdges = [0, 1, 2, 3].sort((a, b) => edgeDepth[b] - edgeDepth[a]).slice(0, 2);
            return (
              <g key={idx} style={{ cursor: 'move' }}
                onMouseDown={(evt) => startPlatformMove(evt, e)}
                onTouchStart={(evt) => startPlatformTouchMove(evt, e)}>
                {visibleEdges.map((ei, i) => {
                  const [a, b] = edges[ei];
                  const face = `${top[a].sx},${top[a].sy} ${top[b].sx},${top[b].sy} ${bottom[b].sx},${bottom[b].sy} ${bottom[a].sx},${bottom[a].sy}`;
                  return <polygon key={ei} points={face} fill={`hsl(268, 18%, ${bright - 4 - i * 3}%)`} stroke={isSel ? '#c084fc' : '#57516c'} strokeWidth={isSel ? 0.04 : 0.015} />;
                })}
                <polygon points={topPts} fill={`hsl(268, 22%, ${bright + 10}%)`} stroke={isSel ? '#c084fc' : '#4a3d78'} strokeWidth={isSel ? 0.04 : 0.02} />
                <text x={(top[0].sx + top[2].sx) / 2} y={(top[0].sy + top[2].sy) / 2} fontSize={0.28} fill="#c084fc" className="mono" textAnchor="middle" opacity={0.8}>{e.name}</text>
              </g>
            );
          }
          const d = it.d;
          const isPrincipal = d.role === 'principal';
          const feet = P(d.pos.x, d.pos.y, d.z);
          const head = P(d.pos.x, d.pos.y, d.z + (isPrincipal ? 1.7 : 1.5));
          const r = isPrincipal ? 0.24 : 0.19;
          const isSel = selected?.type === 'dancer' && selected.id === d.id;
          return (
            <g key={idx}>
              <line x1={feet.sx} y1={feet.sy} x2={head.sx} y2={head.sy} stroke={d.color} strokeWidth={isPrincipal ? 0.09 : 0.07} strokeLinecap="round" opacity={0.85} />
              <circle cx={head.sx} cy={head.sy} r={r} fill={d.color} stroke="#0a0910" strokeWidth={0.02} />
              <text x={head.sx} y={head.sy + 0.08} fontSize={r * 1.1} fill="#0a0910" textAnchor="middle" fontWeight={700} className="sans">{d.name}</text>
              {isSel && <circle cx={head.sx} cy={head.sy} r={r + 0.15} fill="none" stroke={d.color} strokeWidth={0.02} strokeDasharray="0.1 0.08" />}
              {isPrincipal && <text x={head.sx} y={head.sy - r - 0.1} fontSize={0.22} fill="#c084fc" textAnchor="middle">★</text>}
            </g>
          );
        })}

        {/* Spots como CONO real: ápice en la parrilla, base = círculo del radio real del haz.
            Se ve el volumen y la huella de piso que realmente ocupa la luz, no una línea suelta. */}
        <defs>
          {spots.map((l) => {
            const apex = P(l.pos.x, l.pos.y, l.rigHeight || 6);
            const base = P(l.pos.x, l.pos.y, 0);
            return (
              <linearGradient key={`cg-${l.id}`} id={`cone-${l.id}`} gradientUnits="userSpaceOnUse" x1={apex.sx} y1={apex.sy} x2={base.sx} y2={base.sy}>
                <stop offset="0%" stopColor={l.color} stopOpacity={0.03} />
                <stop offset="100%" stopColor={l.color} stopOpacity={0.22} />
              </linearGradient>
            );
          })}
        </defs>
        <g style={{ mixBlendMode: 'screen' }}>
          {spots.map((l) => {
            const apex = P(l.pos.x, l.pos.y, l.rigHeight || 6);
            const N = 20;
            const basePts = [];
            for (let i = 0; i < N; i++) {
              const ang = (i / N) * Math.PI * 2;
              const bx = l.pos.x + l.radius * Math.cos(ang);
              const by = l.pos.y + l.radius * Math.sin(ang);
              basePts.push(P(bx, by, 0));
            }
            const hull = convexHull([apex, ...basePts]);
            const hullPts = hull.map((p) => `${p.sx},${p.sy}`).join(' ');
            const footprintPts = basePts.map((p) => `${p.sx},${p.sy}`).join(' ');
            const op = l.intensity / 100;
            return (
              <g key={`sp-${l.id}`} opacity={op}>
                {/* Cuerpo del cono: volumen translúcido, más brillante hacia la base */}
                <polygon points={hullPts} fill={`url(#cone-${l.id})`} stroke={l.color} strokeWidth={0.015} strokeOpacity={0.25} />
                {/* Huella real en el piso — acá es donde efectivamente pega la luz */}
                <polygon points={footprintPts} fill={l.color} opacity={0.35} stroke={l.color} strokeWidth={0.02} strokeOpacity={0.6} />
                {/* Fuente en la parrilla */}
                <circle cx={apex.sx} cy={apex.sy} r={0.09} fill={l.color} opacity={0.9} />
              </g>
            );
          })}
          {lasers.map((l) => {
            const origin = P(l.originX, l.originY, l.originZ || 4);
            const end = P(l.pos.x, l.pos.y, 0);
            return <line key={`la-${l.id}`} x1={origin.sx} y1={origin.sy} x2={end.sx} y2={end.sy} stroke={l.color} strokeWidth={0.04} opacity={(l.intensity / 100) * 0.85} strokeLinecap="round" />;
          })}
        </g>

        {flashOverlay.map((f, i) => (
          <rect key={i} x={vbX} y={vbY} width={vbW} height={vbH} fill={f.color} opacity={f.intensity * 0.7} style={{ mixBlendMode: 'screen', pointerEvents: 'none' }} />
        ))}
      </svg>
      <div style={{ display: 'flex', gap: 16, marginTop: 8, alignItems: 'center', padding: '0 4px' }}>
        <div style={{ flex: 1 }}>
          <div className="mono" style={{ fontSize: 9, color: '#8a83a0', marginBottom: 2, letterSpacing: '0.1em' }}>ÁNGULO (ARRASTRÁ O DESLIZÁ) · {Math.round(azimuth)}°</div>
          <input type="range" min={0} max={359} step={1} value={azimuth} onChange={(e) => setAzimuth(Number(e.target.value))} style={{ width: '100%', accentColor: '#c084fc' }} />
        </div>
        <div style={{ flex: 1 }}>
          <div className="mono" style={{ fontSize: 9, color: '#8a83a0', marginBottom: 2, letterSpacing: '0.1em' }}>ALTURA DE CÁMARA · {Math.round(elevation)}°</div>
          <input type="range" min={5} max={85} step={1} value={elevation} onChange={(e) => setElevation(Number(e.target.value))} style={{ width: '100%', accentColor: '#c084fc' }} />
        </div>
        <button onClick={() => { setAzimuth(35); setElevation(32); }} className="mono btn"
          style={{ background: '#17141f', color: '#8a83a0', border: '1px solid #272238', padding: '6px 10px', borderRadius: 8, fontSize: 9, cursor: 'pointer', letterSpacing: '0.1em' }}>
          RESET
        </button>
      </div>
    </div>
  );
}

function Timeline({ duration, currentTime, onScrub, dancers, lights, keyframes, selected, onSelectKeyframe, showCounts = false, bpm = 120, loopA = null, loopB = null, laneMax = 140 }) {
  const barRef = useRef(null);
  const [dragging, setDragging] = useState(false);

  const posFromClientX = (clientX) => {
    const rect = barRef.current.getBoundingClientRect();
    const pct = (clientX - rect.left) / rect.width;
    return Math.max(0, Math.min(1, pct)) * duration;
  };

  useEffect(() => {
    if (!dragging) return;
    const onMove = (e) => { const cx = e.touches ? e.touches[0].clientX : e.clientX; onScrub(posFromClientX(cx)); };
    const onUp = () => setDragging(false);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('touchmove', onMove, { passive: false });
    window.addEventListener('touchend', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('touchmove', onMove);
      window.removeEventListener('touchend', onUp);
    };
  }, [dragging, duration]);

  const entities = [
    ...dancers.map((d) => ({ id: d.id, name: d.name, color: d.color, entityKind: 'dancer', role: d.role })),
    ...lights.map((l) => ({ id: l.id, name: l.name, color: l.color, entityKind: 'light', lightType: l.type })),
  ];
  const tickInterval = duration > 120 ? 10 : duration > 30 ? 5 : 1;
  const secondsPerBeat = 60 / bpm;
  const beatCount = showCounts ? Math.floor(duration / secondsPerBeat) + 1 : 0;

  return (
    <div>
      <div ref={barRef}
        onMouseDown={(e) => { setDragging(true); onScrub(posFromClientX(e.clientX)); }}
        onTouchStart={(e) => { setDragging(true); onScrub(posFromClientX(e.touches[0].clientX)); }}
        style={{ position: 'relative', height: 34, background: '#17141f', border: '1px solid #272238', borderRadius: 17, cursor: 'pointer', touchAction: 'none', userSelect: 'none' }}>
        {loopA !== null && loopB !== null && loopB > loopA && (
          <div style={{
            position: 'absolute', left: `${(loopA / duration) * 100}%`, width: `${((loopB - loopA) / duration) * 100}%`,
            top: 0, bottom: 0, background: 'rgba(244,185,66,0.12)', borderLeft: '1px solid #c084fc', borderRight: '1px solid #c084fc',
            pointerEvents: 'none',
          }} />
        )}
        {showCounts ? (
          Array.from({ length: beatCount }, (_, i) => {
            const t = i * secondsPerBeat;
            if (t > duration) return null;
            const countInPhrase = (i % 8) + 1;
            const major = countInPhrase === 1;
            return (
              <div key={`beat${i}`} style={{ position: 'absolute', left: `${(t / duration) * 100}%`, top: major ? 0 : 18, bottom: 0, width: major ? 1.5 : 1, background: major ? '#7dd3fc' : '#241f30' }} />
            );
          })
        ) : (
          Array.from({ length: Math.floor(duration) + 1 }, (_, i) => {
            const major = i % tickInterval === 0;
            return <div key={i} style={{ position: 'absolute', left: `${(i / duration) * 100}%`, top: major ? 0 : 16, bottom: 0, width: 1, background: major ? '#57516c' : '#272238' }} />;
          })
        )}
        {showCounts ? (
          Array.from({ length: Math.ceil(beatCount / 8) }, (_, i) => {
            const t = i * 8 * secondsPerBeat;
            if (t > duration) return null;
            return (
              <div key={`phrase${i}`} className="mono" style={{ position: 'absolute', left: `${(t / duration) * 100}%`, top: 3, fontSize: 9, color: '#7dd3fc', transform: t > duration * 0.96 ? 'translateX(calc(-100% - 3px))' : 'translateX(3px)', pointerEvents: 'none' }}>
                F{i + 1}
              </div>
            );
          })
        ) : (
          Array.from({ length: Math.floor(duration / tickInterval) + 1 }, (_, i) => {
            const t = i * tickInterval;
            if (t > duration) return null;
            return (
              <div key={i} className="mono" style={{ position: 'absolute', left: `${(t / duration) * 100}%`, top: 3, fontSize: 9, color: '#6f688a', transform: t > duration * 0.96 ? 'translateX(calc(-100% - 3px))' : 'translateX(3px)', pointerEvents: 'none' }}>
                {Math.floor(t / 60)}:{Math.floor(t % 60).toString().padStart(2, '0')}
              </div>
            );
          })
        )}
        <div style={{ position: 'absolute', left: `${(currentTime / duration) * 100}%`, top: -4, bottom: -4, width: 2, background: '#c084fc', boxShadow: '0 0 8px rgba(244,185,66,0.7)', pointerEvents: 'none' }}>
          <div style={{ position: 'absolute', top: -6, left: -5, width: 12, height: 8, background: '#c084fc', clipPath: 'polygon(0 0, 100% 0, 50% 100%)' }} />
        </div>
      </div>
      <div className="stage-lane" style={{ marginTop: 6, maxHeight: laneMax, overflowY: 'auto' }}>
        {entities.map((e) => {
          const kfs = keyframes.filter((k) => k.entityType === e.entityKind && k.entityId === e.id);
          const isSelected = selected?.type === e.entityKind && selected.id === e.id;
          const icon = e.entityKind === 'dancer'
            ? (e.role === 'principal' ? '★ ' : '')
            : ({ spot: '◉ ', flash: '✦ ', laser: '⇢ ' }[e.lightType] || '');
          return (
            <div key={`${e.entityKind}-${e.id}`} style={{ position: 'relative', height: 20, marginBottom: 2, background: isSelected ? '#1c1730' : 'transparent', borderRadius: 6, display: 'flex', alignItems: 'center' }}>
              <div className="mono" style={{ width: 100, fontSize: 10, color: isSelected ? '#f2e9db' : '#8a83a0', paddingLeft: 6, display: 'flex', alignItems: 'center', gap: 6, letterSpacing: '0.05em' }}>
                <div style={{ width: 6, height: 6, borderRadius: 8, background: e.color, flexShrink: 0 }} />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{icon}{e.name}</span>
              </div>
              <div style={{ flex: 1, position: 'relative', height: '100%', borderLeft: '1px solid #272238' }}>
                {kfs.map((k) => (
                  <div key={k.id}
                    onClick={(ev) => { ev.stopPropagation(); onSelectKeyframe(k); }}
                    style={{ position: 'absolute', left: `${(k.time / duration) * 100}%`, top: '50%', transform: 'translate(-50%, -50%) rotate(45deg)', width: 9, height: 9, background: e.color, cursor: 'pointer', border: '1px solid #0a0910' }}
                    title={`${e.name} @ ${k.time.toFixed(2)}s`} />
                ))}
                <div style={{ position: 'absolute', left: `${(currentTime / duration) * 100}%`, top: 0, bottom: 0, width: 1, background: '#c084fc', opacity: 0.5, pointerEvents: 'none' }} />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ================================================================
// MODO BAILARÍN — vista de solo lectura, conectada al mismo storage
// compartido de equipo que usa el modo Coreógrafo. Un bailarín elige
// la pieza y su nombre, y ve SOLO lo suyo: conteos, próxima marca,
// notas del coreógrafo y su camino en el escenario.
// ================================================================
function DancerModeApp({ onExit }) {
  const [projects, setProjects] = useState([]);
  const [loadingList, setLoadingList] = useState(true);
  const [projectId, setProjectId] = useState(null);
  const [projectData, setProjectData] = useState(null);
  const [loadingProject, setLoadingProject] = useState(false);
  const [dancerId, setDancerId] = useState(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [showCueList, setShowCueList] = useState(false);
  const [dancerShows, setDancerShows] = useState([]);
  const [viewingBitacoraShow, setViewingBitacoraShow] = useState(null); // show completo, para ver solo su bitácora
  const lastFrameRef = useRef(0);
  // Práctica: velocidad, loop de la frase actual y espejo (como practicar frente al espejo del salón)
  const [speed, setSpeed] = useState(1);
  const [loop, setLoop] = useState(null); // { a, b, phrase }
  const [mirror, setMirror] = useState(false);
  const speedRef = useRef(1); speedRef.current = speed;
  const loopRef = useRef(null); loopRef.current = loop;
  const dAudioRef = useRef(null);
  const togglePlayRef = useRef(null);
  const vp = useViewport();

  useEffect(() => {
    (async () => {
      setLoadingList(true);
      setProjects(await listTeamProjects());
      setDancerShows(await listShows());
      setLoadingList(false);
    })();
  }, []);

  const openProject = async (id) => {
    setLoadingProject(true);
    const data = await getTeamProject(id);
    setProjectData(data);
    setProjectId(id);
    setDancerId(null);
    setCurrentTime(0);
    setLoadingProject(false);
  };

  const duration = projectData?.duration || 60;

  useEffect(() => {
    if (!playing) return;
    let raf;
    lastFrameRef.current = performance.now();
    const tick = (now) => {
      const dt = (now - lastFrameRef.current) / 1000;
      lastFrameRef.current = now;
      const au = dAudioRef.current;
      const useAudio = au && au.src && !au.error;
      setCurrentTime((t) => {
        const nt = useAudio ? ((!au.paused && au.readyState >= 2) ? au.currentTime : t) : t + dt * speedRef.current;
        const lp = loopRef.current;
        if (lp && nt >= lp.b) {
          const a = dAudioRef.current; if (a) { try { a.currentTime = lp.a; } catch (e) {} }
          return lp.a;
        }
        if (nt >= duration) { setPlaying(false); return duration; }
        return nt;
      });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, duration]);

  // Canción en el modo bailarín (si el coreógrafo la guardó con la pieza): sigue el play, la velocidad y el loop
  const dAudioUrl = useMemo(() => (projectData?.audioDataUrl ? dataUrlToObjectUrl(projectData.audioDataUrl) : null), [projectData?.audioDataUrl]);
  useEffect(() => { const a = dAudioRef.current; if (a) { a.playbackRate = speed; try { a.preservesPitch = true; a.webkitPreservesPitch = true; } catch (e) {} } }, [speed, dAudioUrl]);
  useEffect(() => { const a = dAudioRef.current; if (!a || !dAudioUrl) return; if (!playing) a.pause(); }, [playing, dAudioUrl]);
  useEffect(() => {
    const a = dAudioRef.current;
    if (!a || !dAudioUrl) return;
    const diff = Math.abs(a.currentTime - currentTime);
    if ((!playing && diff > 0.05) || (playing && diff > 1.2)) { try { a.currentTime = currentTime; } catch (e) {} }
  }, [currentTime, dAudioUrl, playing]);
  const togglePlayD = () => {
    const a = dAudioRef.current;
    if (a && dAudioUrl) {
      if (!playing) { try { a.currentTime = currentTime; a.playbackRate = speed; } catch (e) {} a.play().catch(() => {}); } else a.pause();
    }
    setPlaying((p) => !p);
  };
  togglePlayRef.current = togglePlayD;

  useEffect(() => {
    const onKey = (e) => {
      if (e.code === 'Space') { e.preventDefault(); if (togglePlayRef.current) togglePlayRef.current(); else setPlaying((p) => !p); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const interp = (kfs, time) => {
    const sorted = kfs.slice().sort((a, b) => a.time - b.time);
    if (sorted.length === 0) return null;
    if (time <= sorted[0].time) return { ...sorted[0] };
    if (time >= sorted[sorted.length - 1].time) return { ...sorted[sorted.length - 1] };
    for (let i = 0; i < sorted.length - 1; i++) {
      if (time >= sorted[i].time && time <= sorted[i + 1].time) {
        const t = segProgress(sorted[i], sorted[i + 1], time);
        if (typeof sorted[i + 1].curveX === 'number' && typeof sorted[i + 1].curveY === 'number') {
          return bezierPoint(sorted[i].x, sorted[i].y, sorted[i + 1].curveX, sorted[i + 1].curveY, sorted[i + 1].x, sorted[i + 1].y, t);
        }
        return { x: sorted[i].x + (sorted[i + 1].x - sorted[i].x) * t, y: sorted[i].y + (sorted[i + 1].y - sorted[i].y) * t };
      }
    }
    return { ...sorted[0] };
  };

  // ---- Pantalla: bitácora de un show (solo lectura, sin notas privadas) ----
  if (viewingBitacoraShow) {
    return (
      <div className="sans app-shell" style={{ background: '#0a0910', color: '#f2e9db', display: 'flex', flexDirection: 'column' }}>
        <header style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '14px 16px', borderBottom: '1px solid #272238', flexShrink: 0 }}>
          <div style={{ flex: 1 }}>
            <div className="mono grad-text" style={{ fontSize: 12, fontWeight: 700, letterSpacing: '0.1em' }}>📅 BITÁCORA</div>
            <div className="mono" style={{ fontSize: 9, color: '#6f688a' }}>{viewingBitacoraShow.name}</div>
          </div>
          <button onClick={() => setViewingBitacoraShow(null)} className="icon-btn" style={{ width: 32, height: 32, fontSize: 20 }}>×</button>
        </header>
        <div style={{ flex: 1, overflowY: 'auto', padding: 16 }}>
          <BitacoraEventList events={viewingBitacoraShow.bitacora?.events || []} readOnly />
        </div>
      </div>
    );
  }

  // ---- Pantalla 1: elegir pieza (suelta, o dentro de un show) ----
  if (!projectData) {
    return (
      <div className="sans app-shell" style={{ background: '#0a0910', color: '#f2e9db', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: 24, overflowY: 'auto' }}>
        <div className="mono grad-text" style={{ fontSize: 13, letterSpacing: '0.25em', fontWeight: 700, marginBottom: 4 }}>COREUS</div>
        <div className="mono" style={{ fontSize: 10, color: '#8a83a0', letterSpacing: '0.15em', marginBottom: 24 }}>MODO BAILARÍN</div>

        {dancerShows.length > 0 && (
          <div style={{ width: '100%', maxWidth: 420, marginBottom: 24 }}>
            <div className="mono" style={{ fontSize: 10, color: '#f472b6', letterSpacing: '0.15em', marginBottom: 8 }}>🎭 SHOWS</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {dancerShows.map((show) => (
                <div key={show.id} style={{ background: '#14121f', border: '1px solid #272238', borderRadius: 10, padding: '10px 14px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                    <span style={{ fontSize: 13, color: '#f2e9db', fontWeight: 600 }}>{show.name}</span>
                    <span className="mono" style={{ fontSize: 9, color: '#6f688a' }}>{show.pieceIds.length} pieza{show.pieceIds.length !== 1 ? 's' : ''}</span>
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button onClick={() => setViewingBitacoraShow(show)} className="mono btn"
                      style={{ flex: 1, padding: '7px 8px', background: '#272238', color: '#7dd3fc', border: '1px solid #2a2440', borderRadius: 6, fontSize: 10, cursor: 'pointer', fontWeight: 700 }}>
                      📅 VER BITÁCORA
                    </button>
                  </div>
                  {show.pieceIds.length > 0 && (
                    <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 4 }}>
                      {show.pieceIds.map((pid, idx) => {
                        const piece = projects.find((p) => p.id === pid);
                        return (
                          <button key={pid} onClick={() => openProject(pid)} disabled={loadingProject} className="mono btn"
                            style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 10px', background: '#0a0910', border: '1px solid #1c1a28', borderRadius: 6, color: '#cfc7e0', fontSize: 11, cursor: loadingProject ? 'wait' : 'pointer', textAlign: 'left' }}>
                            <span>{idx + 1}. {piece?.name || pid}</span>
                            <span style={{ color: '#c084fc' }}>→</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        <div style={{ width: '100%', maxWidth: 420 }}>
          {dancerShows.length > 0 && <div className="mono" style={{ fontSize: 10, color: '#8a83a0', letterSpacing: '0.15em', marginBottom: 8 }}>PIEZAS SUELTAS</div>}
          {loadingList ? (
            <p className="mono" style={{ fontSize: 12, color: '#6f688a', textAlign: 'center' }}>Buscando piezas del equipo…</p>
          ) : projects.length === 0 ? (
            <p className="mono" style={{ fontSize: 12, color: '#6f688a', textAlign: 'center', lineHeight: 1.6 }}>
              Todavía no hay ninguna pieza guardada para el equipo.<br />Pedile al coreógrafo que guarde una desde "👥 EQUIPO".
            </p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {projects.map((p) => (
                <button key={p.id} onClick={() => openProject(p.id)} disabled={loadingProject}
                  className="mono btn" style={{
                    display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                    padding: '14px 16px', background: '#14121f', border: '1px solid #272238', borderRadius: 10,
                    color: '#f2e9db', fontSize: 13, cursor: loadingProject ? 'wait' : 'pointer', textAlign: 'left',
                  }}>
                  <span>{p.name}</span>
                  <span style={{ color: '#c084fc' }}>→</span>
                </button>
              ))}
            </div>
          )}
        </div>
        <button onClick={onExit} className="mono btn" style={{ marginTop: 28, background: 'transparent', color: '#6f688a', border: '1px solid #272238', padding: '8px 16px', borderRadius: 20, fontSize: 10, cursor: 'pointer', letterSpacing: '0.1em' }}>
          ← VOLVER A MODO COREÓGRAFO
        </button>
      </div>
    );
  }

  // ---- Pantalla 2: elegir cuál bailarín soy ----
  if (!dancerId) {
    return (
      <div className="sans app-shell" style={{ background: '#0a0910', color: '#f2e9db', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
        <div className="mono" style={{ fontSize: 11, color: '#8a83a0', letterSpacing: '0.1em', marginBottom: 4 }}>{projectData.name}</div>
        <div className="mono grad-text" style={{ fontSize: 16, letterSpacing: '0.05em', fontWeight: 700, marginBottom: 24 }}>¿QUIÉN SOS?</div>
        <div style={{ width: '100%', maxWidth: 360, display: 'flex', flexDirection: 'column', gap: 10 }}>
          {(projectData.dancers || []).map((d) => (
            <button key={d.id} onClick={() => setDancerId(d.id)} className="mono btn" style={{
              display: 'flex', alignItems: 'center', gap: 12, padding: '14px 16px',
              background: '#14121f', border: '1px solid #272238', borderRadius: 10, cursor: 'pointer',
            }}>
              <div style={{
                width: 22, height: 22, borderRadius: d.role === 'principal' ? 5 : 11,
                background: `radial-gradient(circle at 30% 30%, ${d.color}, ${d.color}dd)`,
                transform: d.role === 'principal' ? 'rotate(45deg)' : 'none', flexShrink: 0,
              }} />
              <span style={{ fontSize: 14, color: '#f2e9db' }}>{d.name}</span>
              {d.role === 'principal' && <span className="mono" style={{ fontSize: 9, color: '#c084fc', letterSpacing: '0.1em' }}>★ PRINCIPAL</span>}
            </button>
          ))}
          {(projectData.dancers || []).length === 0 && (
            <p className="mono" style={{ fontSize: 12, color: '#6f688a', textAlign: 'center' }}>Esta pieza todavía no tiene bailarines cargados.</p>
          )}
        </div>
        <button onClick={() => setProjectData(null)} className="mono btn" style={{ marginTop: 24, background: 'transparent', color: '#6f688a', border: '1px solid #272238', padding: '8px 16px', borderRadius: 20, fontSize: 10, cursor: 'pointer', letterSpacing: '0.1em' }}>
          ← ELEGIR OTRA PIEZA
        </button>
      </div>
    );
  }

  // ---- Pantalla 3: vista en vivo del bailarín ----
  const dancer = (projectData.dancers || []).find((d) => d.id === dancerId);
  const myKfs = (projectData.keyframes || []).filter((k) => k.entityType === 'dancer' && k.entityId === dancerId).sort((a, b) => a.time - b.time);
  const otherDancers = (projectData.dancers || []).filter((d) => d.id !== dancerId);
  const myPos = interp(myKfs, currentTime);
  const gridCols = projectData.gridCols || 16, gridRows = projectData.gridRows || 10;
  const bpm = projectData.bpm || 120;
  const secondsPerBeat = 60 / bpm;
  const count = Math.floor(currentTime / secondsPerBeat) % 8 + 1;
  const phrase = Math.floor(currentTime / secondsPerBeat / 8) + 1;

  const segs = [];
  for (let i = 0; i < myKfs.length - 1; i++) {
    const a = myKfs[i], b = myKfs[i + 1];
    segs.push({ id: b.id, fromTime: a.time, toTime: b.time, note: b.note || '', x: b.x, y: b.y });
  }
  const activeSegIdx = segs.findIndex((s) => currentTime >= s.fromTime && currentTime <= s.toTime);
  const activeNote = activeSegIdx >= 0 ? segs[activeSegIdx].note : '';
  const nextSeg = segs[activeSegIdx + 1] || segs[0];

  // Proximidad: ¿hay otro bailarín muy cerca ahora mismo? Útil para no chocar sin ver el mapa completo.
  let nearestOther = null, nearestDist = Infinity;
  if (myPos) {
    otherDancers.forEach((d) => {
      const kfs = (projectData.keyframes || []).filter((k) => k.entityType === 'dancer' && k.entityId === d.id);
      const pos = interp(kfs, currentTime);
      if (pos) {
        const dist = Math.hypot(pos.x - myPos.x, pos.y - myPos.y);
        if (dist < nearestDist) { nearestDist = dist; nearestOther = d; }
      }
    });
  }
  const isNear = nearestOther && nearestDist < 1.5;

  // Instrucción "AHORA": qué tiene que hacer este bailarín en este momento, en counts
  const myFacing = facingAt(myKfs, currentTime);
  const curSeg = activeSegIdx >= 0 ? segs[activeSegIdx] : null;
  const movingNow = curSeg && myPos && Math.hypot(curSeg.x - myPos.x, curSeg.y - myPos.y) > 0.05 && currentTime < curSeg.toTime;
  const upcoming = segs.find((sg) => sg.fromTime > currentTime + 0.02);
  const countsUntil = (t) => Math.max(1, Math.ceil((t - currentTime) / secondsPerBeat));
  const nowText = movingNow
    ? `Movete hasta (${curSeg.x.toFixed(1)}, ${curSeg.y.toFixed(1)}) · ${countsUntil(curSeg.toTime)} ${countsUntil(curSeg.toTime) === 1 ? 'count' : 'counts'}`
    : upcoming
      ? `Quedate en tu lugar · te movés en ${countsUntil(upcoming.fromTime)} ${countsUntil(upcoming.fromTime) === 1 ? 'count' : 'counts'}`
      : myKfs.length ? 'Quedate en tu lugar hasta el final' : 'Sin marcas para vos en esta pieza';
  const phraseStart = (phrase - 1) * 8 * secondsPerBeat;
  const toggleLoop = () => {
    if (loop) { setLoop(null); return; }
    setLoop({ a: phraseStart, b: Math.min(duration, phraseStart + 8 * secondsPerBeat), phrase });
  };
  const jumpCounts = (n) => {
    const t = Math.max(0, Math.min(duration, currentTime + n * secondsPerBeat));
    setCurrentTime(t);
    const a = dAudioRef.current; if (a && dAudioUrl) { try { a.currentTime = t; } catch (e) {} }
  };

  const pad = 0.7;
  return (
    <div className="sans app-shell" style={{ background: '#0a0910', color: '#f2e9db', display: 'flex', flexDirection: 'column' }}>
      <header style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 16px', borderBottom: '1px solid #272238', flexShrink: 0 }}>
        <div style={{
          width: 20, height: 20, borderRadius: dancer?.role === 'principal' ? 5 : 10,
          background: dancer ? `radial-gradient(circle at 30% 30%, ${dancer.color}, ${dancer.color}dd)` : '#272238',
          transform: dancer?.role === 'principal' ? 'rotate(45deg)' : 'none', flexShrink: 0,
        }} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="mono" style={{ fontSize: 12, color: '#f2e9db', fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{dancer?.name}</div>
          <div className="mono" style={{ fontSize: 9, color: '#6f688a' }}>{projectData.name}</div>
        </div>
        <button onClick={() => setDancerId(null)} className="mono btn" style={{ background: 'transparent', color: '#6f688a', border: '1px solid #272238', padding: '5px 10px', borderRadius: 14, fontSize: 9, cursor: 'pointer' }}>CAMBIAR</button>
        <button onClick={onExit} className="icon-btn" title="Salir del modo bailarín">×</button>
      </header>

      <div className={`dancer-body${vp.width >= 900 && vp.width > vp.height ? ' landscape' : ''}`} style={{ flex: 1, overflowY: 'auto', padding: 16, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 16 }}>
        {/* Notas generales de la pieza, del coreógrafo para todo el equipo */}
        {projectData.generalNotes && (
          <div style={{ width: '100%', maxWidth: 720, background: '#14121f', border: '1px solid #272238', borderRadius: 10, padding: '8px 12px' }}>
            <div className="mono" style={{ fontSize: 8, color: '#6f688a', letterSpacing: '0.1em', marginBottom: 2 }}>NOTAS GENERALES DE LA PIEZA</div>
            <div style={{ fontSize: 11, color: '#cfc7e0', lineHeight: 1.4 }}>{projectData.generalNotes}</div>
          </div>
        )}

        {/* Conteo grande: se lee a dos metros con la tablet en el piso */}
        <div style={{ textAlign: 'center' }}>
          <div className="mono grad-text dancer-count" style={{ fontSize: 'clamp(64px, 11vh, 190px)', fontWeight: 800, lineHeight: 0.95 }}>{count}</div>
          <div className="mono" style={{ fontSize: 12, color: '#8a83a0', letterSpacing: '0.2em', marginTop: 6 }}>COUNT · FRASE {phrase} · {fmt(currentTime)}</div>
        </div>

        {/* AHORA: una sola instrucción clara */}
        <div className="dancer-now" style={{ width: '100%', maxWidth: 720, background: '#14121f', border: '1px solid rgba(192,132,252,0.55)', borderRadius: 16, padding: '12px 16px' }}>
          <div className="mono" style={{ fontSize: 10, color: '#c084fc', letterSpacing: '0.2em' }}>AHORA</div>
          <div style={{ fontSize: 'clamp(16px, 2.4vh, 22px)', fontWeight: 700, marginTop: 2 }}>{nowText}</div>
          {typeof myFacing === 'number' && <div className="mono" style={{ fontSize: 11, color: '#7dd3fc', marginTop: 4 }}>Mirando {FACING_LABEL[myFacing] || `${myFacing}°`}</div>}
        </div>

        {/* Aviso de proximidad a otro bailarín */}
        {isNear && (
          <div className="mono" style={{ fontSize: 10, color: '#f472b6', letterSpacing: '0.05em', display: 'flex', alignItems: 'center', gap: 6 }}>
            <span style={{ width: 7, height: 7, borderRadius: 4, background: nearestOther.color }} />
            cerca de {nearestOther.name} ({nearestDist.toFixed(1)}m)
          </div>
        )}

        {/* Nota del coreógrafo para este instante */}
        {activeNote && (
          <div style={{ width: '100%', maxWidth: 720, background: '#14121f', border: '1px solid #c084fc', borderRadius: 10, padding: '10px 14px' }}>
            <div className="mono" style={{ fontSize: 9, color: '#c084fc', letterSpacing: '0.1em', marginBottom: 3 }}>📝 NOTA DEL COREÓGRAFO</div>
            <div style={{ fontSize: 13, color: '#f2e9db' }}>{activeNote}</div>
          </div>
        )}

        {/* Mini escenario: yo destacado, los demás apenas insinuados. En tablet ocupa todo el espacio posible. */}
        <div className="dancer-stage-wrap" style={{ width: '100%', maxWidth: `min(900px, calc((100vh - 690px) * ${((gridCols + pad * 2) / (gridRows + pad * 2)).toFixed(3)}))`, minWidth: 300 }}>
          <svg className="dancer-stage" viewBox={`${-pad} ${-pad} ${gridCols + pad * 2} ${gridRows + pad * 2}`} style={{ width: '100%', background: '#1a1628', border: '1px solid ' + (mirror ? '#7dd3fc' : '#272238'), borderRadius: 10, display: 'block' }}>
            <g transform={mirror ? `translate(${gridCols} 0) scale(-1 1)` : undefined}>
            {Array.from({ length: gridCols + 1 }, (_, i) => <line key={`v${i}`} x1={i} y1={0} x2={i} y2={gridRows} stroke="#2a2440" strokeWidth={0.012} />)}
            {Array.from({ length: gridRows + 1 }, (_, i) => <line key={`h${i}`} x1={0} y1={i} x2={gridCols} y2={i} stroke="#2a2440" strokeWidth={0.012} />)}
            {(projectData.stageElements || []).map((el) => (
              <rect key={el.id} x={el.x} y={el.y} width={el.w} height={el.d}
                transform={el.rot ? `rotate(${el.rot} ${el.x + el.w / 2} ${el.y + el.d / 2})` : undefined}
                fill="rgba(192,132,252,0.1)" stroke="#3a3350" strokeWidth={0.02} />
            ))}
            {/* Otros bailarines: apenas insinuados, solo para tener noción de espacio */}
            {otherDancers.map((d) => {
              const kfs = (projectData.keyframes || []).filter((k) => k.entityType === 'dancer' && k.entityId === d.id);
              const pos = interp(kfs, currentTime);
              if (!pos) return null;
              return <circle key={d.id} cx={pos.x} cy={pos.y} r={0.28} fill={d.color} opacity={0.25} />;
            })}
            {/* Mi camino completo */}
            {myKfs.length > 1 && (
              <path d={myKfs.map((k, i) => {
                  if (i === 0) return `M ${k.x},${k.y}`;
                  const hasCurve = typeof k.curveX === 'number' && typeof k.curveY === 'number';
                  return hasCurve ? `Q ${k.curveX},${k.curveY} ${k.x},${k.y}` : `L ${k.x},${k.y}`;
                }).join(' ')} fill="none" stroke={dancer?.color || '#c084fc'} strokeWidth={0.04} strokeDasharray="0.12 0.1" opacity={0.5} />
            )}
            {/* Yo, bien destacado */}
            {myPos && (
              <g>
                <circle cx={myPos.x} cy={myPos.y} r={0.55} fill="none" stroke={dancer?.color || '#c084fc'} strokeWidth={0.03} opacity={0.4} className="breathe-sel" style={{ transformBox: 'fill-box', transformOrigin: 'center' }} />
                {typeof myFacing === 'number' && (() => {
                  const a = (myFacing * Math.PI) / 180, sp = 0.5, L = 1.05;
                  const p1 = [myPos.x + Math.sin(a - sp) * L, myPos.y + Math.cos(a - sp) * L], p2 = [myPos.x + Math.sin(a + sp) * L, myPos.y + Math.cos(a + sp) * L];
                  return <path d={`M ${myPos.x},${myPos.y} L ${p1[0]},${p1[1]} A ${L} ${L} 0 0 0 ${p2[0]},${p2[1]} Z`} fill={dancer?.color || '#c084fc'} opacity={0.3} />;
                })()}
                <circle cx={myPos.x} cy={myPos.y} r={0.4} fill={dancer?.color || '#c084fc'} stroke="#0a0910" strokeWidth={0.04} />
              </g>
            )}
            </g>
            {myPos && <text x={mirror ? gridCols - myPos.x : myPos.x} y={myPos.y + 0.13} fontSize={0.38} fill="#0a0910" textAnchor="middle" fontWeight={700} className="sans">{dancer?.name?.[0] || '?'}</text>}
          </svg>
          <div className="mono" style={{ textAlign: 'center', fontSize: 10, color: '#7dd3fc', letterSpacing: '0.2em', marginTop: 4 }}>▼ PÚBLICO{mirror ? ' · EN ESPEJO (izquierda y derecha invertidas)' : ''}</div>

          {/* Práctica */}
          <div className="dancer-practice" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, justifyContent: 'center', marginTop: 12 }}>
            <button onClick={toggleLoop} className="mono" aria-pressed={!!loop}
              style={{ padding: '10px 14px', borderRadius: 22, fontSize: 12, fontWeight: 700, cursor: 'pointer', letterSpacing: '0.05em',
                background: loop ? 'rgba(192,132,252,0.18)' : '#17141f', color: loop ? '#c084fc' : '#cfc7e0', border: '1px solid ' + (loop ? '#c084fc' : '#2a2440') }}>
              ⟲ {loop ? `LOOP FRASE ${loop.phrase} · QUITAR` : `LOOP FRASE ${phrase}`}
            </button>
            <div role="group" aria-label="Velocidad" style={{ display: 'flex', border: '1px solid #2a2440', borderRadius: 22, overflow: 'hidden' }}>
              {[0.5, 0.75, 1].map((v) => (
                <button key={v} onClick={() => setSpeed(v)} className="mono" aria-pressed={speed === v}
                  style={{ padding: '10px 14px', fontSize: 12, fontWeight: 700, cursor: 'pointer', border: 'none',
                    background: speed === v ? 'linear-gradient(120deg, #7dd3fc, #c084fc, #f472b6)' : '#17141f', color: speed === v ? '#0a0910' : '#cfc7e0' }}>{v}×</button>
              ))}
            </div>
            <button onClick={() => setMirror((m) => !m)} className="mono" aria-pressed={mirror}
              style={{ padding: '10px 14px', borderRadius: 22, fontSize: 12, fontWeight: 700, cursor: 'pointer',
                background: mirror ? 'rgba(125,211,252,0.16)' : '#17141f', color: mirror ? '#7dd3fc' : '#cfc7e0', border: '1px solid ' + (mirror ? '#7dd3fc' : '#2a2440') }}>
              ⇋ ESPEJO
            </button>
          </div>
        </div>


        {/* Lista completa de mis marcas — para repasar toda la pieza de un vistazo */}
        <div style={{ width: '100%', maxWidth: 720 }}>
          <button onClick={() => setShowCueList((s) => !s)} className="mono btn"
            style={{ width: '100%', display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: '#14121f', border: '1px solid #272238', borderRadius: 10, padding: '8px 12px', color: '#8a83a0', fontSize: 10, letterSpacing: '0.1em', cursor: 'pointer' }}>
            <span>📋 TODAS MIS MARCAS ({segs.length + (myKfs.length > 0 ? 1 : 0)})</span>
            <span style={{ transform: showCueList ? 'rotate(180deg)' : 'none', transition: 'transform 120ms' }}>▾</span>
          </button>
          {showCueList && (
            <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 3, maxHeight: 260, overflowY: 'auto' }}>
              {myKfs.length > 0 && (
                <div onClick={() => setCurrentTime(myKfs[0].time)} style={{ padding: '6px 10px', borderRadius: 6, background: '#14121f', cursor: 'pointer' }}>
                  <span className="mono" style={{ fontSize: 10, color: '#8a83a0' }}>{myKfs[0].time.toFixed(1)}s</span>
                  <span className="mono" style={{ fontSize: 10, color: '#6f688a', marginLeft: 8 }}>posición inicial: ({myKfs[0].x.toFixed(1)}, {myKfs[0].y.toFixed(1)})</span>
                </div>
              )}
              {segs.map((s, i) => (
                <div key={s.id} onClick={() => setCurrentTime(s.fromTime)}
                  style={{ padding: '6px 10px', borderRadius: 6, cursor: 'pointer', background: i === activeSegIdx ? '#1c1730' : '#14121f', borderLeft: i === activeSegIdx ? `2px solid ${dancer?.color}` : '2px solid transparent' }}>
                  <span className="mono" style={{ fontSize: 10, color: '#8a83a0' }}>{s.fromTime.toFixed(1)}s → {s.toTime.toFixed(1)}s</span>
                  <span className="mono" style={{ fontSize: 10, color: '#6f688a', marginLeft: 8 }}>a ({s.x.toFixed(1)}, {s.y.toFixed(1)})</span>
                  {s.note && <div style={{ fontSize: 11, color: '#c084fc', marginTop: 2 }}>📝 {s.note}</div>}
                </div>
              ))}
              {segs.length === 0 && myKfs.length === 0 && (
                <p className="mono" style={{ fontSize: 10, color: '#57516c', textAlign: 'center' }}>Todavía no tenés marcas cargadas en esta pieza.</p>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Transporte */}
      <div style={{ borderTop: '1px solid #272238', padding: '12px 16px', flexShrink: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 10 }}>
          <button onClick={() => jumpCounts(-2)} className="mono btn" aria-label="Volver 2 counts"
            style={{ background: '#17141f', color: '#cfc7e0', border: '1px solid #272238', padding: '8px 10px', borderRadius: 14, fontSize: 11, cursor: 'pointer', fontWeight: 700 }}>−2c</button>
          <button onClick={togglePlayD} aria-label={playing ? 'Pausa' : 'Reproducir'} style={{
            width: 56, height: 56, borderRadius: 28, border: 'none', cursor: 'pointer', fontSize: 18, fontWeight: 800,
            background: 'linear-gradient(120deg, #7dd3fc, #c084fc, #f472b6)', color: '#0a0910', boxShadow: '0 0 18px rgba(192,132,252,0.45)',
          }}>{playing ? '❚❚' : '▶'}</button>
          <button onClick={() => jumpCounts(2)} className="mono btn" aria-label="Avanzar 2 counts"
            style={{ background: '#17141f', color: '#cfc7e0', border: '1px solid #272238', padding: '8px 10px', borderRadius: 14, fontSize: 11, cursor: 'pointer', fontWeight: 700 }}>+2c</button>
          <button onClick={() => { setPlaying(false); setCurrentTime(0); }} className="mono btn" style={{ background: '#17141f', color: '#f2e9db', border: '1px solid #272238', padding: '8px 12px', borderRadius: 8, fontSize: 10, cursor: 'pointer' }}>⏮</button>
          <div className="mono" style={{ fontSize: 11, color: '#6f688a' }}>{fmt(currentTime)} / {fmt(duration)}</div>
        </div>
        <div onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          setCurrentTime(Math.max(0, Math.min(duration, ((e.clientX - rect.left) / rect.width) * duration)));
        }} style={{ position: 'relative', height: 24, background: '#17141f', border: '1px solid #272238', borderRadius: 12, cursor: 'pointer' }}>
          {loop && <div style={{ position: 'absolute', left: `${(loop.a / duration) * 100}%`, width: `${((loop.b - loop.a) / duration) * 100}%`, top: 0, bottom: 0, background: 'rgba(192,132,252,0.25)', borderRadius: 10 }} />}
          {segs.map((s) => (
            <div key={s.id} style={{ position: 'absolute', left: `${(s.toTime / duration) * 100}%`, top: 2, bottom: 2, width: 2, background: s.note ? '#c084fc' : '#3a3350', borderRadius: 1 }} />
          ))}
          <div style={{ position: 'absolute', left: `${(currentTime / duration) * 100}%`, top: -2, bottom: -2, width: 2, background: '#c084fc', boxShadow: '0 0 6px rgba(192,132,252,0.7)' }} />
        </div>
        <p className="mono" style={{ fontSize: 9, color: '#57516c', marginTop: 8, textAlign: 'center' }}>
          {dAudioUrl ? `Solo lectura · con la canción de la pieza · velocidad ${speed}× · barra espaciadora para play/pausa` : 'Solo lectura · sin sonido (el coreógrafo no guardó la canción con la pieza) · barra espaciadora para play/pausa'}
        </p>
        {dAudioUrl && <audio ref={dAudioRef} src={dAudioUrl} preload="auto" playsInline />}
      </div>
    </div>
  );
}
