// Le vent prévu en particules sur la carte publique (WeSoar, 02/01/2027 : « Affiche sur live.wesoar.fr un bouton pour
// montrer les particules de vent »), celui de l'appli WS Nav, à plat et sans rotation. Repris de l'appli (changer ensemble) :
//   src/nav/forecastWind.ts    les cases de 0,5° : AROME HD (10 à 100 m du sol), AROME (1000 à 4000 m), heure par heure
//   src/map/windParticles.ts   les traits, en WebGL dans leur propre canvas : la carte n'est pas redessinée pour eux
//   src/nav/windStations.ts    windTint, les couleurs
// Lu au serveur (GET /api/v1/wind), rien n'est demandé avant le clic sur le bouton.

const fr = /^fr/i.test(navigator.language);
const T = fr ? {
  btn: 'Vent prévu', height: 'Hauteur', hour: 'Heure', agl: '{m} m du sol', alt: '{m} m d’altitude',
  loading: 'Vent prévu : chargement…', none: 'Pas de vent prévu ici (France et Alpes seulement)', zoom: 'Zoome pour voir le vent prévu', failed: 'Vent prévu indisponible, nouvel essai automatique',
  credit: 'Vent prévu : AROME, Météo-France (via Open-Meteo)',
} : {
  btn: 'Forecast wind', height: 'Height', hour: 'Hour', agl: '{m} m above ground', alt: '{m} m altitude',
  loading: 'Forecast wind: loading…', none: 'No forecast wind here (France and the Alps only)', zoom: 'Zoom in to see the forecast wind', failed: 'Forecast wind unavailable, trying again by itself',
  credit: 'Forecast wind: AROME, Météo-France (via Open-Meteo)',
};

// ── les données ─────────────────────────────────────────────────────────────────────────────────────────────────

/** cases d'une vue au plus (un grand écran au zoom 7), et gardées en mémoire */
const MAX_VIEW = 140, KEEP = 420;
/** l'index est redemandé après, ce qui a manqué après (ms) */
const INDEX_MS = 30 * 60e3, RETRY_MS = 15e3;

class ForecastWind {
  constructor(onChange) {
    this.onChange = onChange;
    this.index = null; this.day = 0; this.hour = 0; this.level = 0;
    /** l'heure est celle du lecteur ; sinon celle de maintenant, suivie */
    this.chosen = false;
    this.cells = new Map(); this.asked = false; this.askedAt = -Infinity; this.failed = false; this.tick = 0;
  }

  /** l'index, redemandé quand il est vieux */
  async open(now = Date.now()) {
    if (this.asked || now - this.askedAt < (this.failed ? RETRY_MS : INDEX_MS)) return;
    this.asked = true; this.askedAt = now;
    try {
      const r = await fetch('/api/v1/wind', { signal: AbortSignal.timeout(20000) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const ix = await r.json();
      if (!Array.isArray(ix.days) || !ix.days.length || !Array.isArray(ix.levels)) throw new Error('index');
      ix.alts ??= [];
      if (ix.id !== this.index?.id) {
        const want = (this.chosen && this.time()) || now / 1000;
        this.index = ix; this.cells.clear();
        this.level = Math.min(this.level, ix.levels.length + ix.alts.length - 1);
        this.pick(want);
      }
      this.failed = false;
    } catch { this.failed = true; }
    this.asked = false;
    this.onChange();
  }

  time() { return this.index?.days[this.day]?.[this.hour] ?? 0; }
  /** l'heure de la prévision la plus proche */
  pick(at) {
    let best = Infinity;
    this.index?.days.forEach((hs, d) => hs.forEach((t, h) => { const far = Math.abs(t - at); if (far < best) { best = far; this.day = d; this.hour = h; } }));
  }

  points(ix) { return this.level < ix.levels.length ? ix.n : ix.altN; }
  key(r, c) { return `${this.day}/${this.level}/${r}/${c}`; }

  /** demande les cases d'une vue ; ce qu'il y a à y montrer : ok, loading, none, zoom, failed */
  look(south, west, north, east, now = Date.now()) {
    const ix = this.index;
    if (!ix) return this.failed ? 'failed' : 'loading';
    const r0 = Math.max(0, Math.floor((south - ix.la0) / ix.cell)), r1 = Math.min(ix.rows - 1, Math.floor((north - ix.la0) / ix.cell));
    const c0 = Math.max(0, Math.floor((west - ix.lo0) / ix.cell)), c1 = Math.min(ix.cols - 1, Math.floor((east - ix.lo0) / ix.cell));
    if (r1 < r0 || c1 < c0) return 'none';
    if ((r1 - r0 + 1) * (c1 - c0 + 1) > MAX_VIEW) return 'zoom';
    let busy = 0, bad = 0, some = 0;
    this.tick++;
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
      const k = this.key(r, c);
      let x = this.cells.get(k);
      if (!x) this.cells.set(k, x = { data: null, used: 0, failedAt: -Infinity, busy: false });
      x.used = this.tick;
      // failedAt 0 : une réponse, avec ou sans valeurs
      if (!x.busy && x.failedAt !== 0 && now - x.failedAt > RETRY_MS) void this.ask(ix, k, r, c, x);
      if (x.busy) busy++; else if (x.data) some++; else if (x.failedAt) bad++;
    }
    if (this.cells.size > KEEP) for (const [k, x] of [...this.cells].sort((a, b) => a[1].used - b[1].used).slice(0, this.cells.size - KEEP)) if (x.used !== this.tick && !x.busy) this.cells.delete(k);
    return some ? 'ok' : busy ? 'loading' : bad ? 'failed' : 'none';
  }

  async ask(ix, key, r, c, x) {
    const d = this.day, l = this.level, n = this.points(ix), step = (l === 0 ? 3 : 2) * n * n;
    x.busy = true;
    try {
      const a = await fetch(`/api/v1/wind/${ix.id}/${d}/${l}/${r}/${c}`, { signal: AbortSignal.timeout(30000) });
      // ce calcul n'est plus sur le serveur : l'index tout de suite
      if (a.status === 404) this.askedAt = -Infinity;
      if (!a.ok) throw new Error('HTTP ' + a.status);
      const b = a.status === 204 ? null : new Uint8Array(await a.arrayBuffer());
      if (b?.length && b.length !== ix.days[d].length * step) throw new Error('taille');
      // chaque octet est l'écart avec l'heure d'avant
      if (b) for (let i = step; i < b.length; i++) b[i] += b[i - step];
      x.data = b?.length ? b : null; x.failedAt = 0;
    } catch { x.failedAt = Date.now(); }
    x.busy = false;
    if (this.cells.get(key) === x) this.onChange();
  }

  /** le vent là (m/s : vers l'est, vers le nord), entre les quatre points autour ; false : pas connu */
  at(lat, lon, out) {
    const ix = this.index;
    if (!ix) return false;
    const fy = (lat - ix.la0) / ix.cell, fx = (lon - ix.lo0) / ix.cell, r = Math.floor(fy), c = Math.floor(fx);
    const data = this.cells.get(this.key(r, c))?.data;
    if (!data) return false;
    const n = this.points(ix), gy = (fy - r) * (n - 1), gx = (fx - c) * (n - 1), y = Math.min(n - 2, gy | 0), x = Math.min(n - 2, gx | 0), b = gy - y, a = gx - x;
    const nn = n * n, p = this.hour * (this.level === 0 ? 3 : 2) * nn + y * n + x;
    // 0 : pas de valeur
    if (!data[p] || !data[p + 1] || !data[p + n] || !data[p + n + 1]) return false;
    const mix = q => (data[q] * (1 - a) + data[q + 1] * a) * (1 - b) + (data[q + n] * (1 - a) + data[q + n + 1] * a) * b;
    out[0] = (mix(p) - 128) * ix.unit; out[1] = (mix(p + nn) - 128) * ix.unit;
    return true;
  }
}

// ── les particules ──────────────────────────────────────────────────────────────────────────────────────────────

/** un trait pour tant de px², et au plus ; points gardés de chaque trait, temps entre deux (s) ; vitesse à l'écran */
const PER_PX2 = 1100, MAX = 1600, LEN = 24, STEP = 1 / 30, PX_PER_MS = 6, PX_MIN = 4;
/** nombres d'un segment pour la puce graphique : ses deux bouts, leur force, le vent (km/h), 1 pour la pointe */
const SEG = 8;
/** les couleurs données à la puce graphique : une tous les 2,5 km/h, jusqu'à 40 */
const TINTS = 17, TINT_KMH = 2.5;
/** un trait sorti de la vue de tant revient de l'autre côté (px) ; les traits comptés par carrés de ce côté (px) : un
 *  nouveau naît au moins rempli de TRIES endroits, aucun où il y en a FULL fois la moyenne, et il en finit là */
const OUT = 40, SQUARE = 40, TRIES = 40, FULL = 1.5;

/** vert, orange, rouge, sans marches : à mi-chemin à 15 et 25 km/h */
function windTint(kmh) {
  const k = Math.max(0, Math.min(2, (kmh - 10) / 10)), i = Math.min(1, Math.floor(k)), f = k - i;
  const [a, b] = ['#A9FF9E', '#FFB21A', '#FF4A3A'].slice(i, i + 2).map(c => [1, 3, 5].map(at => parseInt(c.slice(at, at + 2), 16) / 255));
  return a.map((x, n) => Math.sqrt(x * x * (1 - f) + b[n] * b[n] * f));
}

const VERT = `#version 300 es
layout(location=0) in vec4 ab; layout(location=1) in vec4 af; uniform vec2 view; uniform vec3 shift; uniform vec3 cols[${TINTS}];
out float side; out float past; out float fade; out vec3 col;
void main() {
  vec2 a = shift.x * ab.xy + shift.yz; vec2 b = shift.x * ab.zw + shift.yz;
  vec2 d = b - a; vec2 t = d / max(length(d), 1e-4); float q = float(gl_VertexID >> 1) * 2. - 1.;
  float end = float(gl_VertexID & 1); side = q * 3.1; past = end * af.w * 3.1 - (1. - end) * length(d);
  fade = mix(af.x, af.y, end); float c = clamp(af.z / ${TINT_KMH}, 0., ${TINTS - 1}. - .001); col = mix(cols[int(c)], cols[int(c) + 1], fract(c));
  vec2 xy = mix(a, b + t * af.w * 3.1, end) + vec2(-t.y, t.x) * side;
  gl_Position = vec4(xy / view * vec2(2., -2.) + vec2(-1., 1.), 0., 1.);
}`;
const FRAG = `#version 300 es
precision highp float; in float side; in float past; in float fade; in vec3 col; out vec4 o;
void main() {
  float d = length(vec2(side, max(past, 0.))), core = 1. - smoothstep(.9, 1.6, d), edge = (1. - smoothstep(1.6, 2.8, d)) * .4;
  o = vec4(col * core, max(core, edge)) * fade;
}`;

const mercX = lon => (lon + 180) / 360;
const mercY = lat => 0.5 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / (2 * Math.PI);
const latOf = y => (Math.atan(Math.exp((0.5 - y) * 2 * Math.PI)) * 360) / Math.PI - 90;

/** vue : écran = o + (monde − c) × size (Mercator, 0 à 1) */
class Particles {
  /** at(lat, lon, out) : le vent à un endroit, false quand il n'est pas connu */
  constructor(map, at) {
    this.map = map; this.at = at;
    this.cv = Object.assign(document.createElement('canvas'), { className: 'wind-flow' });
    this.cv.addEventListener('webglcontextlost', e => { e.preventDefault(); this.ready = false; });
    this.cv.addEventListener('webglcontextrestored', () => this.init());
    this.gl = null; this.ready = false; this.raf = 0; this.n = 0; this.wind = [0, 0];
    this.count = new Uint16Array(0); this.next = new Uint16Array(0); this.row = 1;
    this.frame = this.frame.bind(this);
    // une image de la carte vient d'être dessinée : les traits aux mêmes endroits
    this.follow = () => { this.drawn = this.look(); if (this.laid) this.paint(this.drawn); };
  }

  start() {
    if (this.raf) return;
    if (!this.cv.isConnected) this.map.getCanvas().after(this.cv);
    if (!this.gl) { this.gl = this.cv.getContext('webgl2', { antialias: false, premultipliedAlpha: true }); this.init(); }
    this.cv.style.display = '';
    this.last = performance.now(); this.acc = 0; this.n = 0; this.laid = this.drawn = null;
    this.map.on('render', this.follow);
    this.raf = requestAnimationFrame(this.frame);
  }

  stop() {
    if (this.raf) { cancelAnimationFrame(this.raf); this.map.off('render', this.follow); }
    this.raf = 0;
    this.cv.style.display = 'none';
  }

  /** le vent a changé (autre heure, autre hauteur) : les traits repartent */
  restart() { this.n = 0; }

  init() {
    const gl = this.gl;
    if (!gl) return;
    const p = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, src); gl.compileShader(s); gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    this.ready = !!gl.getProgramParameter(p, gl.LINK_STATUS);
    if (!this.ready) return;
    gl.useProgram(p);
    this.uView = gl.getUniformLocation(p, 'view'); this.uShift = gl.getUniformLocation(p, 'shift');
    gl.uniform3fv(gl.getUniformLocation(p, 'cols'), Array.from({ length: TINTS }, (_, i) => windTint(i * TINT_KMH)).flat());
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    for (const [i, off] of [[0, 0], [1, 16]]) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 4, gl.FLOAT, false, SEG * 4, off); gl.vertexAttribDivisor(i, 1); }
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0, 0, 0, 0);
  }

  look() {
    const m = this.map, box = m.getContainer(), c = m.getCenter(), o = m.project(c);
    return { w: box.clientWidth, h: box.clientHeight, cx: mercX(c.lng), cy: mercY(c.lat), ox: o.x, oy: o.y, size: 512 * 2 ** m.getZoom() };
  }

  frame(t) {
    this.raf = requestAnimationFrame(this.frame);
    this.acc += Math.min(0.1, (t - this.last) / 1000); this.last = t;
    if (this.acc < STEP * 0.95) return;
    const v = this.drawn ?? this.look();
    if (!(v.w > 0 && v.h > 0)) return;
    this.seed(v);
    for (let k = 0; k < 3 && this.acc >= STEP * 0.95; k++) { this.step(v); this.acc -= STEP; }
    this.lay(v);
    this.paint(v);
  }

  seed(v) {
    const n = Math.min(MAX, Math.round((v.w * v.h) / PER_PX2)), row = Math.ceil(v.w / SQUARE), squares = row * Math.ceil(v.h / SQUARE);
    if (n === this.n && row === this.row && squares === this.count.length) return;
    this.row = row; this.count = new Uint16Array(squares); this.next = new Uint16Array(squares);
    this.n = n;
    this.px = new Float64Array(n * LEN); this.py = new Float64Array(n * LEN); this.kmh = new Float32Array(n * LEN);
    this.head = new Uint8Array(n); this.used = new Uint8Array(n); this.life = new Float32Array(n);
    this.buf = new Float32Array(n * (LEN - 1) * SEG);
    // ni tous nés, ni tous finis ensemble
    for (let i = 0; i < n; i++) { this.born(i, v); if (this.used[i]) this.life[i] = Math.random() * 3.5; }
  }

  /** le carré d'un endroit de l'écran, -1 hors de la vue */
  square(v, sx, sy) { return sx < 0 || sy < 0 || sx >= v.w || sy >= v.h ? -1 : Math.floor(sy / SQUARE) * this.row + Math.floor(sx / SQUARE); }
  full(v) { return Math.max(2, Math.round((FULL * this.n * SQUARE * SQUARE) / (v.w * v.h))); }

  /** un trait naît où il y en a le moins ; pas de place ou pas de vent connu : il attend une seconde environ */
  born(i, v) {
    let least = this.full(v), sq = -1;
    for (let k = 0; k < TRIES && least > 0; k++) {
      const sx = Math.random() * v.w, sy = Math.random() * v.h, q = this.square(v, sx, sy);
      if (this.count[q] >= least || !this.put(i, v, sx, sy)) continue;
      least = this.count[q]; sq = q;
    }
    if (sq < 0) { this.used[i] = 0; this.life[i] = 0.5 + Math.random(); return; }
    this.count[sq]++; this.next[sq]++;
  }

  /** un trait posé à un endroit de l'écran ; false, laissé tel quel : pas de vent connu là */
  put(i, v, sx, sy) {
    const mx = v.cx + (sx - v.ox) / v.size, my = v.cy + (sy - v.oy) / v.size;
    if (!this.at(latOf(my), mx * 360 - 180, this.wind)) return false;
    this.px[i * LEN] = mx; this.py[i * LEN] = my;
    this.head[i] = 0; this.used[i] = 1; this.life[i] = 1.5 + Math.random() * 2.5;
    return true;
  }

  step(v) {
    const w = this.wind, full = this.full(v), W = v.w + 2 * OUT, H = v.h + 2 * OUT;
    this.next.fill(0);
    // la carte dézoomée : autant de traits que le sol nouveau en demande quittent le milieu d'un coup
    const zoom = this.laid ? v.size / this.laid.size : 1, go = zoom < 1 ? 1 - zoom * zoom : 0, still = Math.abs(zoom - 1) < 0.005;
    for (let i = 0; i < this.n; i++) {
      const at = i * LEN, h = this.head[i], x = this.px[at + h], y = this.py[at + h];
      this.life[i] -= STEP;
      if (!this.used[i] && this.life[i] > 0) continue;
      if (!this.used[i] || (go && Math.random() < go)) { this.born(i, v); continue; }
      const sx = v.ox + (x - v.cx) * v.size, sy = v.oy + (y - v.cy) * v.size;
      // laissé derrière par la carte ou sorti avec le vent : il rentre de l'autre côté si le vent y souffle vers la vue
      if (sx < -OUT || sy < -OUT || sx > v.w + OUT || sy > v.h + OUT) {
        const nx = ((((sx + OUT) % W) + W) % W) - OUT, ny = ((((sy + OUT) % H) + H) % H) - OUT;
        const inside = still && this.put(i, v, nx, ny);
        if (!inside || (nx < 0 && w[0] <= 0) || (nx > v.w && w[0] >= 0) || (ny < 0 && w[1] >= 0) || (ny > v.h && w[1] <= 0)) this.born(i, v);
        continue;
      }
      const sq = this.square(v, sx, sy);
      if (sq >= 0 && this.life[i] > 0 && this.count[sq] > full && Math.random() < 0.1) { this.life[i] = 0; this.count[sq]--; }
      // fini : sa queue le rattrape, puis il naît ailleurs
      if (this.life[i] < 0 && this.used[i] > 1) { this.used[i]--; continue; }
      if (this.life[i] < 0 || !this.at(latOf(y), x * 360 - 180, w)) { this.born(i, v); continue; }
      if (sq >= 0) this.next[sq]++;
      const ms = Math.hypot(w[0], w[1]), k = ((PX_MIN + PX_PER_MS * ms) * STEP) / v.size / (ms || 1), to = (h + 1) % LEN;
      if (this.used[i] === 1) this.kmh[at + h] = ms * 3.6;
      this.kmh[at + to] = ms * 3.6;
      this.px[at + to] = x + w[0] * k; this.py[at + to] = y - w[1] * k;
      this.head[i] = to;
      if (this.used[i] < LEN) this.used[i]++;
    }
    [this.count, this.next] = [this.next, this.count];
  }

  /** les traits posés sur l'écran d'une vue, pour la puce graphique */
  lay(v) {
    const gl = this.gl, buf = this.buf;
    if (!gl || !this.ready) return;
    let o = 0;
    for (let i = 0; i < this.n; i++) {
      const at = i * LEN, h = this.head[i], tail = this.used[i] - 1;
      let X = 0, Y = 0;
      for (let k = 0; k < this.used[i]; k++) {
        const q = at + ((h - k + LEN) % LEN), x = v.ox + (this.px[q] - v.cx) * v.size, y = v.oy + (this.py[q] - v.cy) * v.size;
        if (k) { buf[o++] = x; buf[o++] = y; buf[o++] = X; buf[o++] = Y; buf[o++] = 1 - k / tail; buf[o++] = 1 - (k - 1) / tail; buf[o++] = this.kmh[q]; buf[o++] = k === 1 ? 1 : 0; }
        X = x; Y = y;
      }
    }
    gl.bufferData(gl.ARRAY_BUFFER, buf.subarray(0, o), gl.STREAM_DRAW);
    this.laid = v; this.segments = o / SEG;
  }

  /** peints pour une vue : les traits posés suivent la carte, rien n'est recalculé */
  paint(v) {
    const gl = this.gl, a = this.laid;
    if (!gl || !this.ready || !a || !(v.w > 0 && v.h > 0)) return;
    const dpr = Math.min(1.5, window.devicePixelRatio || 1), W = Math.round(v.w * dpr), H = Math.round(v.h * dpr);
    if (this.cv.width !== W || this.cv.height !== H) { this.cv.width = W; this.cv.height = H; }
    gl.viewport(0, 0, W, H);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const k = v.size / a.size;
    gl.uniform2f(this.uView, v.w, v.h);
    gl.uniform3f(this.uShift, k, v.ox + (a.cx - v.cx) * v.size - k * a.ox, v.oy + (a.cy - v.cy) * v.size - k * a.oy);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.segments);
  }
}

// ── le bouton et son réglage ────────────────────────────────────────────────────────────────────────────────────

/** les cases d'une vue regardées pendant que la carte bouge ; l'heure suivie, un échec redemandé (ms) */
const MOVE_MS = 300, AGAIN_MS = 15e3;

const CSS = `
.wind-flow{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}
.maplibregl-ctrl-group button.wind-btn{display:grid;place-items:center;color:#333}
.maplibregl-ctrl-group button.wind-btn.on,.maplibregl-ctrl-group button.wind-btn.on:hover{background:#0b6bcb;color:#fff}
.wind-bar{position:absolute;left:50%;bottom:10px;transform:translateX(-50%);z-index:3;display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px;width:max-content;max-width:calc(100% - 20px);padding:6px 10px;border-radius:10px;background:rgba(255,255,255,.95);box-shadow:0 1px 6px rgba(0,0,0,.25);color:#1d2330;font:600 13px/1.3 system-ui,sans-serif;color-scheme:light}
.wind-bar select{width:auto;padding:4px 6px;border:1px solid #cfd5df;border-radius:6px;background:#fff;color:#1d2330;font:inherit}
.wind-bar input{flex:1 1 120px;width:150px;min-width:100px;margin:0;padding:0;border:0;accent-color:#0b6bcb}
.wind-bar output{min-width:84px;text-align:right;font-variant-numeric:tabular-nums}
.wind-bar p{flex-basis:100%;margin:0;color:#7a3d00;font-size:12.5px;text-align:center}
@media (max-width:700px){.wind-bar{gap:4px 8px}.wind-bar input{flex-basis:60px;min-width:60px}.wind-bar output{min-width:0}}`;
const ICON = '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M3 8h11a3 3 0 1 0-3-3M3 12.5h15.5a3 3 0 1 1-3 3M3 17h7.5a2.5 2.5 0 1 1-2.5 2.5"/></svg>';
const el = (tag, props = {}, ...kids) => { const e = document.createElement(tag); Object.assign(e, props); e.append(...kids); return e; };

/** un contrôle MapLibre : le bouton « Vent prévu » ; allumé, les particules et une barre : hauteur, heure */
export class WindControl {
  onAdd(map) {
    this.map = map;
    this.shown = false;
    if (!document.getElementById('wind-css')) document.head.append(el('style', { id: 'wind-css', textContent: CSS }));
    this.btn = el('button', { type: 'button', className: 'wind-btn', title: T.btn, innerHTML: ICON });
    this.btn.setAttribute('aria-label', T.btn); this.btn.setAttribute('aria-pressed', 'false');
    this.btn.addEventListener('click', () => this.toggle());
    this.fw = new ForecastWind(() => this.refresh());
    this.flow = new Particles(map, (lat, lon, out) => this.fw.at(lat, lon, out));
    this.heights = el('select'); this.heights.setAttribute('aria-label', T.height);
    this.hours = el('input', { type: 'range', min: 0, step: 1 }); this.hours.setAttribute('aria-label', T.hour);
    this.when = el('output');
    this.say = el('p', { hidden: true });
    this.say.setAttribute('role', 'status');
    this.bar = el('div', { className: 'wind-bar', hidden: true }, this.heights, this.hours, this.when, this.say);
    this.heights.addEventListener('change', () => { this.fw.level = Number(this.heights.value); this.changed(); });
    this.hours.addEventListener('input', () => { const t = this.fw.index?.days.flat()[Number(this.hours.value)]; if (t) { this.fw.chosen = true; this.fw.pick(t); this.changed(); } });
    map.getContainer().append(this.bar);
    map.on('moveend', () => { if (this.shown) this.refresh(); });
    map.on('move', () => { const now = performance.now(); if (this.shown && now - (this.movedAt ?? 0) > MOVE_MS) { this.movedAt = now; this.refresh(); } });
    // au-dessus des crédits, qui se replient quand la carte bouge ; sur un téléphone, au-dessus de l'échelle aussi
    const feet = map.getContainer().querySelector('.maplibregl-ctrl-bottom-right');
    const lift = () => { const box = map.getContainer().clientWidth < 700 ? feet : feet.querySelector('.maplibregl-ctrl-attrib') ?? feet; this.bar.style.bottom = `${box.offsetHeight + 18}px`; };
    const watch = new ResizeObserver(lift);
    watch.observe(feet); watch.observe(map.getContainer());
    setInterval(() => { if (this.shown && !document.hidden) this.refresh(); }, AGAIN_MS);
    return this.box = el('div', { className: 'maplibregl-ctrl maplibregl-ctrl-group' }, this.btn);
  }

  onRemove() { this.flow.stop(); this.bar.remove(); this.box.remove(); }

  toggle() {
    this.shown = !this.shown;
    // rallumé : l'heure de maintenant
    if (this.shown) this.fw.chosen = false;
    this.btn.classList.toggle('on', this.shown);
    this.btn.setAttribute('aria-pressed', String(this.shown));
    this.bar.hidden = !this.shown;
    this.credit();
    this.refresh();
  }

  /** la source, dans les crédits de la carte tant que le vent est montré : une couche vide qui la porte */
  credit() {
    const m = this.map;
    if (this.shown && !m.getSource('wind')) {
      m.addSource('wind', { type: 'geojson', data: { type: 'FeatureCollection', features: [] }, attribution: T.credit });
      m.addLayer({ id: 'wind', type: 'line', source: 'wind' });
    } else if (!this.shown && m.getSource('wind')) { m.removeLayer('wind'); m.removeSource('wind'); }
  }

  changed() { this.flow.restart(); this.refresh(); }

  refresh() {
    const fw = this.fw;
    if (!this.shown) { this.flow.stop(); return; }
    void fw.open();
    const before = fw.time();
    if (!fw.chosen) fw.pick(Date.now() / 1000);
    if (fw.time() !== before) this.flow.restart();
    const b = this.map.getBounds(), status = fw.look(b.getSouth(), b.getWest(), b.getNorth(), b.getEast());
    if (status === 'ok') this.flow.start(); else this.flow.stop();
    this.draw(status);
  }

  draw(status) {
    const ix = this.fw.index, on = !!ix;
    for (const e of [this.heights, this.hours, this.when]) e.hidden = !on;
    this.say.hidden = status === 'ok';
    if (status !== 'ok') this.say.textContent = T[status];
    if (!on) return;
    if (this.drawnFor !== ix.id) {
      this.drawnFor = ix.id;
      const put = (s, m) => s.replace('{m}', m);
      this.heights.replaceChildren(...[...ix.levels.map(m => put(T.agl, m)), ...ix.alts.map(m => put(T.alt, m))].map((t, i) => el('option', { value: String(i), textContent: t })));
      this.hours.max = String(ix.days.flat().length - 1);
    }
    this.heights.value = String(this.fw.level);
    this.hours.value = String(ix.days.flat().indexOf(this.fw.time()));
    const d = new Date(this.fw.time() * 1000), lang = fr ? 'fr-FR' : 'en-GB';
    this.when.textContent = `${d.toLocaleDateString(lang, { weekday: 'short' })} ${d.toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' })}`;
    this.hours.setAttribute('aria-valuetext', this.when.textContent);
  }
}
