// Le fond « Naturel » des cartes du serveur, fait une fois par tuile et gardé en image (worker de basemap.js). Teintes
// d'altitude, sols (forêts, champs, villages…) et ombrage « Lisible » étaient redessinés par la puce graphique à chaque
// image : plus de la moitié de son temps en zoomant (le pilote, 16/12/2026 : « ça rame encore quand je zoome », « utiliser
// des caches »). Ici chaque tuile devient une image WebP, gardée sur le disque du navigateur (Cache Storage) : la carte
// n'a plus qu'à la poser.
//   reçoit  { cfg } une fois, puis { id, z, x, y, warm } et { drop: id }
//   répond  { id, bitmap } ou { id, error } ; warm : préparée d'avance, pas d'image à rendre
// Mêmes formules que MapLibre (shaders/glsl hillshade_prepare, hillshade multidirectional, color_relief).
'use strict';

/** côté de l'image d'une tuile (px) : une tuile couvre de 512 à 1024 px de la page */
const SIZE = 1024;
const DEM = 512;
/** tuiles de relief décodées gardées en mémoire (1 Mo chacune) */
const KEEP_DEM = 16;
/** images gardées sur le disque (≈ 100 ko chacune), et leur âge au plus : après, la carte est refaite à neuf */
const KEEP_DISK = 1500, MAX_AGE_MS = 30 * 86400e3;
/** tours du disque pour en retirer les plus anciennes : une fois toutes les TRIM_EVERY images écrites */
const TRIM_EVERY = 60;
const WORLD_M = 40075016.6855785;

let cfg = null, store = null, hypso = null;
const queue = [], writes = [];
let running = 0, written = 0;

onmessage = e => {
  const d = e.data;
  if (d.cfg) { setup(d.cfg); return; }
  if (d.drop) { const i = queue.findIndex(j => j.id === d.drop); if (i >= 0) queue.splice(i, 1); return; }
  queue.push(d);
  pump();
};

function setup(c) {
  cfg = c;
  // une couleur par mètre, de 0 au dernier palier
  const s = c.hypso, top = s[s.length - 2];
  hypso = new Uint32Array(top + 1);
  for (let m = 0, i = 0; m <= top; m++) {
    while (i + 2 < s.length - 2 && m > s[i + 2]) i += 2;
    const k = Math.min(1, (m - s[i]) / (s[i + 2] - s[i])), a = s[i + 1], b = s[i + 3];
    hypso[m] = 0xff000000 | Math.round(a[2] + (b[2] - a[2]) * k) << 16 | Math.round(a[1] + (b[1] - a[1]) * k) << 8 | Math.round(a[0] + (b[0] - a[0]) * k);
  }
  // sans Cache Storage (page ouverte sans https) : l'image est refaite à chaque visite. Un fond d'une autre version part
  store = typeof caches === 'undefined' ? Promise.resolve(null) : caches.keys()
    .then(ks => Promise.all(ks.filter(k => k.startsWith('opn-fond-') && k !== c.cache).map(k => caches.delete(k))))
    .then(() => caches.open(c.cache)).catch(() => null);
}

/** deux tuiles à la fois (l'une attend le réseau pendant que l'autre se calcule), celles de la vue avant les préparées */
function pump() {
  while (running < 2 && queue.length) {
    let i = queue.findIndex(j => !j.warm);
    if (i < 0) { if (running) return; i = 0; }
    const j = queue.splice(i, 1)[0];
    running++;
    tile(j).then(bitmap => postMessage({ id: j.id, bitmap }, bitmap ? [bitmap] : []), err => postMessage({ id: j.id, error: String(err?.message ?? err) }))
      .finally(() => { running--; pump(); });
  }
  if (!running && !queue.length) void flush();
}

const urlOf = j => `/fond/${j.z}/${j.x}/${j.y}`;
async function tile(j) {
  const c = await store;
  const hit = c && await c.match(urlOf(j)).catch(() => null);
  if (hit && Date.now() - Number(hit.headers.get('x-at')) < MAX_AGE_MS) return j.warm ? null : createImageBitmap(await hit.blob());
  const { canvas, full } = await draw(j.z, j.x, j.y);
  // une tuile faite sans son relief ou ses sols (réseau coupé) se montre, mais ne se garde pas
  if (c && full) writes.push({ url: urlOf(j), canvas });
  if (writes.length > 12) await flush();
  return j.warm ? null : createImageBitmap(canvas);
}

/** l'écriture sur le disque, quand plus aucune tuile n'est attendue */
async function flush() {
  const c = await store;
  while (c && writes.length) {
    const w = writes.shift();
    try {
      // Safari ne sait pas écrire du WebP et rend un PNG dix fois plus lourd : du JPEG à la place
      let blob = await w.canvas.convertToBlob({ type: 'image/webp', quality: 0.86 });
      if (blob.type !== 'image/webp') blob = await w.canvas.convertToBlob({ type: 'image/jpeg', quality: 0.88 });
      await c.put(w.url, new Response(blob, { headers: { 'Content-Type': blob.type, 'x-at': String(Date.now()) } }));
      if (++written % TRIM_EVERY === 1) { const ks = await c.keys(); for (const k of ks.slice(0, Math.max(0, ks.length - KEEP_DISK))) await c.delete(k); }
    } catch { writes.length = 0; return; /* plus de place : la carte marche sans */ }
    if (queue.length) return;
  }
}

// ── relief ──────────────────────────────────────────────────────────────────────────────────────────────────────────
const dems = new Map();
/** les altitudes d'une tuile de relief, null quand elle n'existe pas (mer, hors couverture) */
function dem(z, x, y) {
  const key = `${z}/${x}/${y}`;
  let p = dems.get(key);
  if (p) { dems.delete(key); dems.set(key, p); return p; }
  p = (async () => {
    const r = await fetch(cfg.dem.replace('{z}', z).replace('{x}', x).replace('{y}', y));
    if (r.status === 404 || r.status === 204) return null;
    if (!r.ok) throw new Error('relief ' + r.status);
    // sans conversion de couleurs : les trois octets sont une hauteur, pas une teinte
    const bmp = await createImageBitmap(await r.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    const x2 = new OffscreenCanvas(DEM, DEM).getContext('2d', { willReadFrequently: true });
    x2.drawImage(bmp, 0, 0, DEM, DEM);
    bmp.close();
    const px = x2.getImageData(0, 0, DEM, DEM).data, out = new Float32Array(DEM * DEM);
    for (let i = 0, k = 0; k < out.length; i += 4, k++) out[k] = px[i] * 256 + px[i + 1] + px[i + 2] / 256 - 32768;
    return out;
  })();
  dems.set(key, p);
  p.catch(() => dems.delete(key));
  for (const k of dems.keys()) { if (dems.size <= KEEP_DEM) break; dems.delete(k); }
  return p;
}

/**
 * les altitudes sous la tuile : { e, n, zoom } — n × n altitudes avec un bord d'un point tout autour (n + 2 par ligne),
 * prolongé en ligne droite pour que l'ombrage de deux tuiles voisines se suive. Le relief est pris un zoom plus fin que
 * la tuile (quatre tuiles de 512), au plus cfg.demMax ; au-delà, un morceau de sa tuile. null : aucun relief ici
 */
async function elevations(z, x, y) {
  let n, zoom, parts;
  if (z < cfg.demMax) {
    n = SIZE; zoom = z + 1;
    parts = [0, 1, 2, 3].map(i => ({ p: dem(zoom, x * 2 + (i & 1), y * 2 + (i >> 1)), sx: 0, sy: 0, w: DEM, dx: (i & 1) * DEM, dy: (i >> 1) * DEM }));
  } else {
    const k = z - cfg.demMax;
    n = DEM >> k; zoom = z;
    parts = [{ p: dem(cfg.demMax, x >> k, y >> k), sx: (x - ((x >> k) << k)) * n, sy: (y - ((y >> k) << k)) * n, w: n, dx: 0, dy: 0 }];
  }
  const got = await Promise.all(parts.map(p => p.p));
  if (got.every(g => !g)) return null;
  const W = n + 2, e = new Float32Array(W * W);
  parts.forEach((p, i) => { const g = got[i]; if (g) for (let r = 0; r < p.w; r++) e.set(g.subarray((p.sy + r) * DEM + p.sx, (p.sy + r) * DEM + p.sx + p.w), (p.dy + r + 1) * W + p.dx + 1); });
  for (let r = 1; r <= n; r++) { const o = r * W; e[o] = 2 * e[o + 1] - e[o + 2]; e[o + n + 1] = 2 * e[o + n] - e[o + n - 1]; }
  for (let c = 0; c < W; c++) { e[c] = 2 * e[W + c] - e[2 * W + c]; e[(n + 1) * W + c] = 2 * e[n * W + c] - e[(n - 1) * W + c]; }
  return { e, n, zoom };
}

const canvasOf = (n, px) => { const c = new OffscreenCanvas(n, n); c.getContext('2d', { willReadFrequently: true }).putImageData(new ImageData(new Uint8ClampedArray(px.buffer), n, n), 0, 0); return c; };

function tint({ e, n }) {
  const out = new Uint32Array(n * n), W = n + 2, top = hypso.length - 1;
  for (let r = 0, k = 0; r < n; r++) for (let o = (r + 1) * W + 1, end = o + n; o < end; o++, k++) { const m = e[o]; out[k] = hypso[m <= 0 ? 0 : m >= top ? top : m + 0.5 | 0]; }
  return canvasOf(n, out);
}

/** l'ombrage à plusieurs lumières : leur moyenne, en couleur et transparence */
function shade({ e, n, zoom }, z, y) {
  const out = new Uint32Array(n * n), W = n + 2, L = cfg.lights.map(l => {
    const alt = l.altitude * Math.PI / 180, az = l.direction * Math.PI / 180, pre = ([r, g, b, a]) => [r / 255 * a, g / 255 * a, b / 255 * a, a].map(v => v / cfg.lights.length);
    return { s: Math.sin(alt), cy: -Math.cos(az) * Math.cos(alt), cx: -Math.sin(az) * Math.cos(alt), hi: pre(l.highlight), lo: pre(l.shadow) };
  });
  const ex = zoom < 15 ? (zoom - 15) * (zoom < 2 ? 0.4 : zoom < 4.5 ? 0.35 : 0.3) : 0;
  // × 2 : hillshade-exaggeration 1
  const k0 = 2 * DEM / 2 ** (ex + 3 + Math.log2(WORLD_M) - zoom), worldN = 2 ** z * n;
  for (let r = 0, k = 0; r < n; r++) {
    // l'échelle de Mercator à cette latitude
    const t = Math.PI * (1 - 2 * (y * n + r + 0.5) / worldN), f = k0 * Math.cosh(t), lim = 8.03 * Math.cosh(t);
    for (let o = (r + 1) * W + 1, end = o + n; o < end; o++, k++) {
      const a = e[o - W - 1], b = e[o - W], c = e[o - W + 1], d = e[o - 1], g = e[o + 1], h = e[o + W - 1], i = e[o + W], j = e[o + W + 1];
      let dx = ((c + g + g + j) - (a + d + d + h)) * f, dy = ((h + i + i + j) - (a + b + b + c)) * f;
      dx = dx > lim ? lim : dx < -lim ? -lim : dx; dy = dy > lim ? lim : dy < -lim ? -lim : dy;
      const inv = 1 / Math.sqrt(1 + dx * dx + dy * dy);
      let R = 0, G = 0, B = 0, A = 0;
      for (let q = 0; q < L.length; q++) {
        const l = L[q];
        let v = (l.s - (dy * l.cy - dx * l.cx)) * inv;
        v = v < 0 ? 0 : v > 1 ? 1 : v;
        const w = v > 0.5 ? 2 * v - 1 : 1 - 2 * v, col = v > 0.5 ? l.hi : l.lo;
        R += col[0] * w; G += col[1] * w; B += col[2] * w; A += col[3] * w;
      }
      if (A > 0) { const u = 255 / A; out[k] = (A * 255 + 0.5 | 0) << 24 | (B * u + 0.5 | 0) << 16 | (G * u + 0.5 | 0) << 8 | (R * u + 0.5 | 0); }
    }
  }
  return canvasOf(n, out);
}

// ── sols ────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** les surfaces des couches demandées d'une tuile vectorielle : { couche: { extent, kinds: Map(sorte → [géométrie…]) } } */
function surfaces(buf, names) {
  const b = new Uint8Array(buf), td = new TextDecoder(), res = {};
  let p = 0;
  const vi = () => { let r = 0, s = 1, c; do { c = b[p++]; r += (c & 127) * s; s *= 128; } while (c > 127); return r; };
  const skip = t => { if (t === 0) vi(); else if (t === 2) { const n = vi(); p += n; } else p += t === 5 ? 4 : 8; };
  const str = () => { const n = vi(), s = td.decode(b.subarray(p, p + n)); p += n; return s; };
  while (p < b.length) {
    const tag = vi();
    if (tag !== 26) { skip(tag & 7); continue; }
    const end = vi() + p, L = { name: '', extent: 4096, keys: [], vals: [], feats: [] };
    while (p < end) {
      const t = vi();
      if (t === 10) L.name = str();
      else if (t === 18) { const n = vi(); L.feats.push(p); p += n; }
      else if (t === 26) L.keys.push(str());
      else if (t === 34) { const e = vi() + p; let v = null; while (p < e) { const q = vi(); if (q === 10) v = str(); else skip(q & 7); } L.vals.push(v); }
      else if (t === 40) L.extent = vi();
      else skip(t & 7);
    }
    if (names.includes(L.name)) {
      const key = L.keys.indexOf('kind'), kinds = new Map();
      for (const at of L.feats) {
        p = at - 1; while (b[p - 1] > 127) p--;
        const e = vi() + p;
        let type = 0, kind = null, geom = null;
        while (p < e) {
          const q = vi();
          if (q === 18) { const x = vi() + p; while (p < x) { const k = vi(), v = vi(); if (k === key) kind = L.vals[v]; } }
          else if (q === 24) type = vi();
          else if (q === 34) { const n = vi(); geom = [p, p + n]; p += n; }
          else skip(q & 7);
        }
        if (type === 3 && kind && geom) { const l = kinds.get(kind); if (l) l.push(geom); else kinds.set(kind, [geom]); }
      }
      res[L.name] = { extent: L.extent, kinds };
    }
    p = end;
  }
  /** trace une géométrie : les trous tournent à l'envers (règle nonzero) */
  const trace = (cx, [from, to], k) => {
    p = from;
    let x = 0, y = 0;
    const zz = () => { const v = vi(); return v % 2 ? -(v + 1) / 2 : v / 2; };
    while (p < to) {
      const c = vi(), n = Math.floor(c / 8), op = c & 7;
      if (op === 7) { cx.closePath(); continue; }
      for (let i = 0; i < n; i++) { x += zz(); y += zz(); if (op === 1) cx.moveTo(x * k, y * k); else cx.lineTo(x * k, y * k); }
    }
  };
  return { res, trace };
}

async function vector(z, x, y) {
  const r = await fetch(cfg.tiles.replace('{z}', z).replace('{x}', x).replace('{y}', y));
  if (r.status === 404 || r.status === 204) return null;
  if (!r.ok) throw new Error('sols ' + r.status);
  return r.arrayBuffer();
}

async function draw(z, x, y) {
  const [el, mvt] = await Promise.allSettled([elevations(z, x, y), vector(z, x, y)]);
  if (el.status === 'rejected' && mvt.status === 'rejected') throw el.reason;
  const canvas = new OffscreenCanvas(SIZE, SIZE), cx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
  cx.imageSmoothingQuality = 'high';
  cx.fillStyle = cfg.bg;
  cx.fillRect(0, 0, SIZE, SIZE);
  if (el.value) cx.drawImage(tint(el.value), 0, 0, SIZE, SIZE);
  if (mvt.value?.byteLength) {
    const { res, trace } = surfaces(mvt.value, ['landuse', 'landcover']);
    for (const s of cfg.grounds[z < 8 ? 'far' : 'near']) {
      const l = res[s.layer];
      if (!l) continue;
      cx.beginPath();
      let any = false;
      for (const k of s.kinds) for (const g of l.kinds.get(k) ?? []) { trace(cx, g, SIZE / l.extent); any = true; }
      if (any) { cx.fillStyle = s.color; cx.fill('nonzero'); }
    }
  }
  if (el.value) cx.drawImage(shade(el.value, z, y), 0, 0, SIZE, SIZE);
  return { canvas, full: el.status === 'fulfilled' && mvt.status === 'fulfilled' };
}
