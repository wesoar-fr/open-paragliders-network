// La hauteur du sol sous un point, pour la hauteur d'un pilote au-dessus du sol : le relief de Mapterhorn, le même que
// celui de la carte (basemap.js : DEM_URL, tuiles Terrarium de DEM_TILE px au zoom DEM_MAXZOOM). Une tuile est lue une
// fois (le navigateur l'a souvent déjà, la carte l'a demandée), décodée et gardée ; la hauteur est interpolée entre les
// quatre pixels voisins. Rien (null) quand la tuile n'existe pas ou n'a pas pu être lue : jamais une hauteur devinée.

const Z = DEM_MAXZOOM, SIZE = DEM_TILE;
/** tuiles gardées décodées (1 Mo chacune) */
const KEEP = 12;
/** une tuile qui n'a pas pu être lue (réseau) est redemandée après RETRY_MS */
const RETRY_MS = 60000;
/** « 12/2120/1463 » → { data: Uint8ClampedArray | null, p: Promise, at } */
const tiles = new Map();

/** le point en pixels du monde au zoom Z */
function pixel(lat, lon) {
  const n = 2 ** Z * SIZE, s = Math.sin((Math.max(-85.05, Math.min(85.05, lat)) * Math.PI) / 180);
  return { x: ((lon + 180) / 360) * n, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n };
}

function tileOf(lat, lon) {
  const { x, y } = pixel(lat, lon), max = 2 ** Z - 1;
  return { tx: Math.min(max, Math.floor(x / SIZE)), ty: Math.min(max, Math.max(0, Math.floor(y / SIZE))), x, y };
}

async function decode(tx, ty) {
  const r = await fetch(DEM_URL.replace('{z}', Z).replace('{x}', tx).replace('{y}', ty));
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(String(r.status));
  // sans conversion de couleurs : les trois octets sont une hauteur, pas une teinte
  const bmp = await createImageBitmap(await r.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const c = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(bmp.width, bmp.height) : Object.assign(document.createElement('canvas'), { width: bmp.width, height: bmp.height });
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0);
  const ok = bmp.width === SIZE && bmp.height === SIZE;
  bmp.close?.();
  return ok ? ctx.getImageData(0, 0, SIZE, SIZE).data : null;
}

function entry(tx, ty) {
  const key = `${tx}/${ty}`;
  let e = tiles.get(key);
  if (e && e.failed && Date.now() - e.failed > RETRY_MS) { tiles.delete(key); e = null; }
  if (e) { tiles.delete(key); tiles.set(key, e); return e; }
  e = { data: undefined, failed: 0 };
  e.p = decode(tx, ty).then(d => { e.data = d; }, () => { e.data = null; e.failed = Date.now(); });
  tiles.set(key, e);
  for (const k of tiles.keys()) { if (tiles.size <= KEEP) break; if (tiles.get(k).data !== undefined) tiles.delete(k); }
  return e;
}

function height(data, px, py) {
  const h = i => data[i] * 256 + data[i + 1] + data[i + 2] / 256 - 32768;
  // les centres des pixels sont à +0,5
  const fx = Math.max(0, Math.min(SIZE - 1, px - 0.5)), fy = Math.max(0, Math.min(SIZE - 1, py - 0.5));
  const x0 = Math.floor(fx), y0 = Math.floor(fy), x1 = Math.min(SIZE - 1, x0 + 1), y1 = Math.min(SIZE - 1, y0 + 1), dx = fx - x0, dy = fy - y0;
  const at = (x, y) => h((y * SIZE + x) * 4);
  return (at(x0, y0) * (1 - dx) + at(x1, y0) * dx) * (1 - dy) + (at(x0, y1) * (1 - dx) + at(x1, y1) * dx) * dy;
}

/** la hauteur du sol (m) si sa tuile est déjà lue ; null : pas de relief ici ; undefined : pas encore lue (groundLoad) */
export function groundAt(lat, lon) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const { tx, ty, x, y } = tileOf(lat, lon), e = tiles.get(`${tx}/${ty}`);
  if (!e || e.data === undefined || (e.failed && Date.now() - e.failed > RETRY_MS)) return undefined;
  return e.data ? height(e.data, x - tx * SIZE, y - ty * SIZE) : null;
}

/** lit la tuile du point, puis la hauteur du sol (m) ou null */
export async function groundLoad(lat, lon) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const { tx, ty } = tileOf(lat, lon);
  await entry(tx, ty).p;
  return groundAt(lat, lon) ?? null;
}

/**
 * la hauteur au-dessus du sol (m, arrondie, jamais négative) d'un point à l'altitude `alt` ; null quand elle n'est pas
 * connue (altitude ou relief absents). La tuile pas encore lue : null, et `then` est appelé quand elle l'est.
 */
export function heightAboveGround(alt, lat, lon, then) {
  if (alt === null || alt === undefined || !Number.isFinite(alt)) return null;
  const g = groundAt(lat, lon);
  if (g === undefined) { groundLoad(lat, lon).then(v => { if (v !== null) then?.(); }); return null; }
  return g === null ? null : Math.max(0, Math.round(alt - g));
}
