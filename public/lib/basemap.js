// Le fond de carte « Naturel » de l'appli WS Nav pour les cartes du serveur (back-office, carte publique, lien de suivi),
// le même que sur le téléphone : couleurs vues d'avion (forêts sombres, alpages, éboulis, neige, lacs profonds), ombrage
// « Lisible » à quatre lumières, courbes de niveau, sommets avec leur icône, et le relief en 3D avec son ciel. Copié de
// l'appli (src/map/baseStyles.ts : NATURAL, vectorStyle ; src/map/layers.ts : addRelief ; src/map/icons.ts : les
// icônes) : changer les deux ensemble. Les tuiles vectorielles Protomaps (OpenStreetMap, zoom 14 au plus) et les polices
// viennent du serveur de cartes de WeSoar, comme pour l'appli ; le relief de Mapterhorn, sans clé. Le relief sert une
// seule fois ses tuiles à la teinte, à l'ombrage et aux courbes.
'use strict';

/** le serveur de cartes de l'appli WS Nav (tools/maps-server) : tuiles Protomaps et polices, CORS ouvert */
const MAPS_SERVER = 'https://nav.wesoar.fr/maps';
const BASE_TILES = MAPS_SERVER + '/tiles/{z}/{x}/{y}.mvt', BASE_GLYPHS = MAPS_SERVER + '/fonts/{fontstack}/{range}.pbf', BASE_MAXZOOM = 14;
const BASE = 'basemap';
const BASE_CREDIT = 'Protomaps <a href="https://www.openstreetmap.org/copyright">© OpenStreetMap</a>';
/** tuiles Terrarium de 512 px en WebP : les données ouvertes de chaque pays (IGN RGE ALTI, swissALTI3D…), Copernicus
 *  GLO-30 ailleurs. Leur zoom 12 (≈ 13 m à 46° N) existe partout ; le 13 seulement où un pays donne plus fin (404
 *  ailleurs), il n'est pas demandé. Jusqu'au 05/12/2026 : Mapzen (256 px, ≈ 27 m, surtout SRTM), dont le relief était
 *  par endroits 10 à 15 m plus bas que celui de l'appli : un pilote au sol y paraissait en l'air */
const DEM_URL = 'https://tiles.mapterhorn.com/{z}/{x}/{y}.webp';
const DEM_TILE = 512, DEM_MAXZOOM = 12;
/** le relief en 3D au plus au zoom 11 (512 px) : un point tous les ≈ 25 m, la « Précision du relief » 25 m de l'appli,
 *  pour que la 3D ne rame pas (le pilote, 09/12/2026 : « Relief à 25m sur la carte en ligne seulement », « Sauf en 2d ») ;
 *  à plat l'ombrage et les courbes restent à ≈ 12 m */
const DEM_3D_MAXZOOM = 11;
const DEM_CREDIT = 'Relief <a href="https://mapterhorn.com/attribution">© Mapterhorn</a>';
/** relief à sa vraie hauteur (demande du 04/11 : plus d’exagération) ; les pilotes en 3D suivent la même échelle */
const EXAGGERATION = 1;
/** finesse du dessin, au plus 1,5 pixel par point (le pilote, 10/12 : la carte rame sur un PC à puce graphique intégrée) :
 *  à 2, un écran de PC fin (×2,3) dessine 3 millions de points à chaque image, mesuré 16 à 27 images/s en 3D sur une
 *  Intel Iris Xe ; à 1,5, presque deux fois moins de points */
const PIXEL_RATIO = Math.min(window.devicePixelRatio || 1, 1.5);
/** couleur sous la carte : celle du sol, pour qu'une image pas encore dessinée ne fasse pas un éclair blanc */
const GROUND = '#93A566';
/** inclinaison de la vue 3D, et la plus forte permise */
const PITCH_3D = 62, MAX_PITCH = 75;
/** le choix 2D / 3D fait avec le bouton */
const VIEW3D_KEY = 'opn.3d';
/** le zoom de vol de l'appli : les icônes et les textes à leur taille ; plus petits en dézoomant, un peu plus grands au
 *  zoom 14 (layers.ts atZoom, iconAtZoom) */
const FLY_ZOOM = 11.2;
const atZoom = (v, min = 0, grow = 1.25) => ['interpolate', ['linear'], ['zoom'], 9, Math.max(min, v * 0.8), FLY_ZOOM, v, 14, v * grow];
const iconAtZoom = v => ['interpolate', ['linear'], ['zoom'], 9, v * 0.55, FLY_ZOOM, v, 14, v * 1.25];
/** les noms de la carte (villes, lacs, sommets, courbes) : 9,5 au zoom de vol, 8,5 au zoom 9, 10,5 au zoom 14 */
const BG_TEXT = atZoom(9.5, 8.5, 10.5 / 9.5);
/** les textes de l'appli posés sur la carte (décollages…) : 11 au zoom de vol, jamais sous 9, 12 au zoom 14 */
const MARK_TEXT = atZoom(11, 9, 12 / 11);
/** pâle dézoomé : 40 % au zoom 9, entier au zoom de vol (layers.ts fadeAtZoom) */
const FADE_AT_ZOOM = ['interpolate', ['linear'], ['zoom'], 9, 0.4, FLY_ZOOM, 1];
/** routes et rivières plus pâles dézoomé : 40 % au zoom 10, entières au zoom 12 */
const zoomedOutFade = (o = 1) => ['interpolate', ['linear'], ['zoom'], 10, 0.4 * o, 12, o];
const FONT_B = ['Noto Sans Bold'], FONT_R = ['Noto Sans Regular'];
/** les noms dans la langue du navigateur quand la carte les a (name:fr, name:en…) */
const MAP_LANG = (navigator.language || 'en').slice(0, 2).toLowerCase();
const nameField = () => ['coalesce', ['get', 'name:' + MAP_LANG], ['get', 'name']];

const demSource = new mlcontour.DemSource({ url: DEM_URL, encoding: 'terrarium', maxzoom: DEM_MAXZOOM, worker: true, cacheSize: 120, timeoutMs: 15000 });
demSource.setupMaplibre(maplibregl);

// des courbes à partir du zoom 10, tous les 100 m, maîtresses tous les 500 m (contours.ts CONTOUR_THRESHOLDS)
const contourTiles = demSource.contourProtocolUrl({
  multiplier: 1, contourLayer: 'contours', elevationKey: 'ele', levelKey: 'level', extent: 4096, buffer: 1, overzoom: 1,
  thresholds: { 10: [100, 500] },
});

// l'ombrage « Lisible » du fond « Naturel » : quatre lumières basses fixes, liées à la carte (l'ombre reste sur le relief
// quand la carte tourne). Pas d'ombre du vrai soleil : rasante le soir et nulle la nuit, elle assombrit toute la carte
const RELIEF = {
  direction: [270, 315, 0, 225],
  altitude: [18, 28, 18, 34],
  highlight: ['rgba(255,243,215,0.62)', 'rgba(255,243,215,0.88)', 'rgba(255,243,215,0.62)', 'rgba(255,243,215,0.30)'],
  shadow: ['rgba(14,22,36,0.80)', 'rgba(14,22,36,1)', 'rgba(14,22,36,0.80)', 'rgba(14,22,36,0.34)'],
  contour: { minor: 'rgba(60,50,35,0.22)', major: 'rgba(60,50,35,0.45)', label: '#3F3526', minorWidth: 0.6, majorWidth: 1.1 },
};
/** le fond « Naturel » de l'appli (baseStyles.ts NATURAL) */
const NATURAL = {
  bg: '#93A566',
  hypso: [0, '#A2AD70', 500, '#93A566', 1000, '#86995B', 1500, '#8C9A5F', 1900, '#9D9B6D', 2150, '#A29C88',
    2400, '#A3A19C', 2900, '#B9B8B6', 3200, '#D8D9DA', 3500, '#F1F3F5'],
  cover: [
    { id: 'farmland', ground: 'farmland', color: '#B9B678', opacity: 0.5 },
    { id: 'grass', ground: 'grass', color: '#8DA35C', opacity: 0.4 },
    { id: 'wetland', ground: 'wetland', color: '#6F8B60', opacity: 0.45 },
    { id: 'sand', ground: 'sand', color: '#D8CCA6', opacity: 0.65 },
    { id: 'rock', ground: 'rock', color: '#AEADA9', opacity: 0.9 },
    { id: 'wood', ground: 'wood', color: '#46653A', opacity: 0.66 },
    { id: 'glacier', ground: 'glacier', color: '#EEF2F6', opacity: 0.92 },
  ],
  urban: ['#E0C9A0', 0.88], industry: ['#C6C1B4', 0.92], water: '#41708C', waterEdge: 'rgba(40,70,90,0.6)', waterway: '#57829E',
  buildings: ['#8C7566', 0.95], buildingEdge: '#5A483C',
  paths: '#6F6350', rail: '#5F5B55', roadMinor: '#D6D1C6', roadCase: '#7D786E', roadMid: '#E2DDD2', roadMajor: '#ECE6D8',
  caseOpacity: 0.55, place: '#262626', waterName: '#2E5670',
};
/** les sortes de sol de Protomaps : landuse (OpenStreetMap, tous zooms) et landcover (Daylight, zooms 0 à 7) */
const GROUND_KINDS = {
  farmland: { use: ['farmland', 'orchard', 'vineyard'], cover: ['farmland'] },
  grass: { use: ['grass', 'grassland', 'meadow', 'heath', 'scrub', 'village_green'], cover: ['grassland', 'scrub'] },
  wetland: { use: ['wetland', 'marsh', 'swamp', 'bog'], cover: [] },
  sand: { use: ['sand', 'beach'], cover: [] },
  rock: { use: ['bare_rock', 'scree', 'shingle', 'rock'], cover: ['barren'] },
  wood: { use: ['wood', 'forest'], cover: ['forest'] },
  glacier: { use: ['glacier'], cover: ['glacier'] },
};

/** les sols dans l'ordre du dessin, l'opacité dans la couleur */
const rgba = (hex, o) => `rgba(${[1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)).join(',')},${o})`;
const GROUNDS = [
  ...NATURAL.cover.filter(c => c.ground !== 'glacier').map(c => ({ ...GROUND_KINDS[c.ground], paint: rgba(c.color, c.opacity) })),
  // villages en beige clair, l'industrie, les voies ferrées et les carrières en gris à part
  { use: ['residential', 'commercial', 'retail'], cover: [], paint: rgba(...NATURAL.urban) },
  { use: ['industrial', 'railway', 'garages', 'quarry'], cover: [], paint: rgba(...NATURAL.industry) },
  ...NATURAL.cover.filter(c => c.ground === 'glacier').map(c => ({ ...GROUND_KINDS[c.ground], paint: rgba(c.color, c.opacity) })),
];

// ── le fond en images ─────────────────────────────────────────────────────────────────────────────────────────────────
// Teintes d'altitude, sols et ombrage faits une fois par tuile dans ground-worker.js et gardés sur le disque du navigateur.
// Un navigateur sans OffscreenCanvas garde les calques redessinés à chaque image.
/** à changer quand le dessin du fond change (couleurs, ombrage, sols) : les images gardées sont refaites */
const FOND_CACHE = 'opn-fond-1';
const FOND_MAXZOOM = 14;
/** une tuile du fond au même zoom que celles des routes (la partie entière du zoom), pour lire les mêmes tuiles : une
 *  source d'images prend le zoom arrondi, √2 le décale d'un demi */
const FOND_TILE = 512 * Math.SQRT2;
const fond = (() => {
  try { if (typeof OffscreenCanvas !== 'function' || !new OffscreenCanvas(1, 1).getContext('2d')) return null; } catch { return null; }
  const nums = c => c[0] === '#' ? [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16)) : c.match(/[\d.]+/g).map(Number);
  const near = GROUNDS.map(g => ({ layer: 'landuse', kinds: g.use, color: g.paint }));
  const far = [...GROUNDS.filter(g => g.cover.length).map(g => ({ layer: 'landcover', kinds: g.cover, color: g.paint })), ...GROUNDS.filter(g => !g.cover.length).map(g => ({ layer: 'landuse', kinds: g.use, color: g.paint }))];
  const cfg = {
    cache: FOND_CACHE, dem: DEM_URL, demMax: DEM_MAXZOOM, tiles: BASE_TILES, bg: NATURAL.bg, grounds: { near, far },
    hypso: NATURAL.hypso.map(v => (typeof v === 'string' ? nums(v) : v)),
    lights: RELIEF.direction.map((direction, i) => ({ direction, altitude: RELIEF.altitude[i], highlight: nums(RELIEF.highlight[i]), shadow: nums(RELIEF.shadow[i]) })),
  };
  const waiting = new Map();
  let id = 0;
  const workers = Array.from({ length: (navigator.hardwareConcurrency || 4) > 4 ? 2 : 1 }, () => {
    const w = new Worker('/lib/ground-worker.js');
    w.onmessage = e => { const p = waiting.get(e.data.id); if (!p) { e.data.bitmap?.close(); return; } waiting.delete(e.data.id); if (e.data.error) p.ko(new Error(e.data.error)); else p.ok(e.data.bitmap); };
    // un worker qui ne démarre pas : ses tuiles sont rendues en erreur au lieu de se faire attendre sans fin
    w.onerror = () => { for (const [n, p] of waiting) if (p.w === w) { waiting.delete(n); p.ko(new Error('fond')); } };
    w.postMessage({ cfg });
    return w;
  });
  /** deux tuiles côte à côte sur deux workers, la même toujours sur le même : son relief y est déjà lu */
  const ask = (z, x, y, warm, signal) => new Promise((ok, ko) => {
    const w = workers[(x + y) % workers.length], n = ++id;
    waiting.set(n, { ok, ko, w });
    signal?.addEventListener('abort', () => { if (waiting.delete(n)) { w.postMessage({ drop: n }); ko(signal.reason ?? new DOMException('', 'AbortError')); } });
    w.postMessage({ id: n, z, x, y, warm });
  });
  maplibregl.addProtocol('fond', async (p, ac) => {
    const [z, x, y] = p.url.slice(7).split('/').map(Number);
    return { data: await ask(z, x, y, false, ac.signal) };
  });
  return { ask };
})();

/** tuiles préparées d'avance, carte immobile : le zoom suivant et le précédent autour du centre, pour que le premier coup
 *  de molette trouve sa carte déjà faite. Pas quand le navigateur demande d'économiser les données */
const WARM_MS = 600, WARM_KEEP = 4000;
function warmFond(map) {
  if (!fond || navigator.connection?.saveData) return;
  const done = new Set();
  let timer = 0;
  map.on('movestart', () => clearTimeout(timer));
  map.on('idle', () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (document.hidden || map.isMoving()) return;
      const c = map.getCenter(), z0 = Math.floor(map.getZoom()), s = Math.sin(c.lat * Math.PI / 180);
      const mx = (c.lng + 180) / 360, my = 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
      if (done.size > WARM_KEEP) done.clear();
      for (const z of [z0 + 1, z0 - 1]) {
        if (z < 0 || z > FOND_MAXZOOM) continue;
        const n = 2 ** z, x0 = Math.round(mx * n) - 1, y0 = Math.round(my * n) - 1;
        for (const [x, y] of [[x0, y0], [x0 + 1, y0], [x0, y0 + 1], [x0 + 1, y0 + 1]]) {
          const k = `${z}/${x}/${y}`;
          if (x < 0 || y < 0 || x >= n || y >= n || done.has(k)) continue;
          done.add(k);
          fond.ask(z, x, y, true).catch(() => done.delete(k));
        }
      }
    }, WARM_MS);
  });
}

function baseStyle() {
  const v = NATURAL;
  const z = (...stops) => ['interpolate', ['exponential', 1.5], ['zoom'], ...stops];
  const kindIs = (...c) => ['match', ['get', 'kind'], c, true, false];
  const detail = (...c) => ['match', ['get', 'kind_detail'], c, true, false];
  const lines = ['match', ['geometry-type'], ['LineString', 'MultiLineString'], true, false];
  const polygons = ['match', ['geometry-type'], ['Polygon', 'MultiPolygon'], true, false];
  const MAJOR = detail('motorway', 'motorway_link', 'trunk', 'trunk_link');
  const MID = detail('primary', 'primary_link', 'secondary', 'secondary_link');
  const MINOR = detail('tertiary', 'tertiary_link', 'residential', 'unclassified', 'living_street');
  // villes, bourgs à partir du zoom 9, villages à partir du 12,5 ; les plus grandes d'abord
  const PLACES = ['step', ['zoom'], detail('city'), 9, detail('city', 'town'), 12.5, detail('city', 'town', 'village')];
  const round = { 'line-cap': 'round', 'line-join': 'round' };
  const halo = 'rgba(255,255,255,0.9)';
  const layer = (id, type, sourceLayer, rest) => ({ id, type, source: BASE, 'source-layer': sourceLayer, ...rest });
  // sans le fond en images : tous les sols dans un seul calque par source, dessinés dans l'ordre de la liste
  // (fill-sort-key). Celui d'OpenStreetMap à partir du zoom 8, la couverture grossière en dessous (landcover)
  const grounds = GROUNDS;
  const ground = (id, sourceLayer, key, list, zooms) => layer(id, 'fill', sourceLayer, {
    ...zooms, filter: kindIs(...list.flatMap(g => g[key])),
    layout: { 'fill-sort-key': ['match', ['get', 'kind'], ...list.flatMap((g, i) => [g[key], i]), 0] },
    paint: { 'fill-color': ['match', ['get', 'kind'], ...list.flatMap(g => [g[key], g.paint]), 'rgba(0,0,0,0)'] },
  });
  const contour = level => ({ type: 'line', source: 'contours', 'source-layer': 'contours', filter: level ? ['>', ['get', 'level'], 0] : ['==', ['get', 'level'], 0] });
  return {
    version: 8,
    glyphs: BASE_GLYPHS,
    sources: {
      [BASE]: { type: 'vector', tiles: [BASE_TILES], maxzoom: BASE_MAXZOOM, attribution: BASE_CREDIT },
      dem: { type: 'raster-dem', tiles: [demSource.sharedDemProtocolUrl], encoding: 'terrarium', tileSize: DEM_TILE, maxzoom: DEM_MAXZOOM, attribution: DEM_CREDIT },
      'dem-3d': { type: 'raster-dem', tiles: [demSource.sharedDemProtocolUrl], encoding: 'terrarium', tileSize: DEM_TILE, maxzoom: DEM_3D_MAXZOOM },
      contours: { type: 'vector', tiles: [contourTiles], maxzoom: 15 },
      ...(fond ? { fond: { type: 'raster', tiles: ['fond://{z}/{x}/{y}'], tileSize: FOND_TILE, maxzoom: FOND_MAXZOOM, attribution: DEM_CREDIT } } : {}),
    },
    // brume et ciel de la vue 3D : ils donnent la profondeur aux crêtes lointaines
    sky: {
      'sky-color': '#8EC2EE', 'horizon-color': '#E4EEF6', 'fog-color': '#DCE6EE', 'sky-horizon-blend': 0.55, 'horizon-fog-blend': 0.6, 'fog-ground-blend': 0.8,
      'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 10, 1, 13, 0],
    },
    layers: [
      { id: 'bg', type: 'background', paint: { 'background-color': v.bg } },
      ...(fond ? [{ id: 'fond', type: 'raster', source: 'fond', paint: { 'raster-fade-duration': 0 } }] : [
      // prés et champs en bas, alpages olive, pierre grise nue au-dessus de 2300 m, puis la neige
      { id: 'hypso', type: 'color-relief', source: 'dem', paint: { 'color-relief-color': ['interpolate', ['linear'], ['elevation'], ...v.hypso], 'color-relief-opacity': 1 } },
      ground('ground-lc', 'landcover', 'cover', grounds.filter(g => g.cover.length), { maxzoom: 8 }),
      ground('ground-far', 'landuse', 'use', grounds.filter(g => !g.cover.length), { maxzoom: 8 }),
      ground('ground', 'landuse', 'use', grounds, { minzoom: 8 }),
      // plusieurs lumières liées à la carte : le relief ne paraît jamais inversé et ne bouge pas quand la carte tourne
      { id: 'relief', type: 'hillshade', source: 'dem', paint: {
        'hillshade-method': 'multidirectional',
        'hillshade-illumination-anchor': 'map',
        'hillshade-illumination-direction': RELIEF.direction,
        'hillshade-illumination-altitude': RELIEF.altitude,
        'hillshade-highlight-color': RELIEF.highlight,
        'hillshade-shadow-color': RELIEF.shadow,
        'hillshade-exaggeration': 1,
      } },
      ]),
      layer('water', 'fill', 'water', { filter: polygons, paint: { 'fill-color': v.water } }),
      layer('water-edge', 'line', 'water', { filter: polygons, paint: { 'line-color': v.waterEdge, 'line-width': 0.7 } }),
      layer('waterway', 'line', 'water', { filter: lines, paint: { 'line-color': v.waterway, 'line-opacity': zoomedOutFade(), 'line-width': ['interpolate', ['linear'], ['zoom'], 9, 0.6, 14, 2] } }),
      layer('boundary', 'line', 'boundaries', { filter: ['==', ['get', 'kind'], 'country'], paint: { 'line-color': '#8A7E9C', 'line-width': 1.2, 'line-dasharray': [3, 2] } }),
      layer('buildings', 'fill', 'buildings', { minzoom: 13, paint: { 'fill-color': v.buildings[0], 'fill-opacity': v.buildings[1], 'fill-outline-color': v.buildingEdge } }),
      layer('paths', 'line', 'roads', { minzoom: 13, filter: kindIs('path'), paint: { 'line-color': v.paths, 'line-width': 0.8, 'line-dasharray': [2, 1.5] } }),
      layer('rail', 'line', 'roads', { minzoom: 10, filter: kindIs('rail'), paint: { 'line-color': v.rail, 'line-width': 1, 'line-dasharray': [4, 2] } }),
      layer('roads-minor', 'line', 'roads', { minzoom: 12, filter: MINOR, layout: round, paint: { 'line-color': v.roadMinor, 'line-width': z(12, 0.8, 16, 4) } }),
      layer('roads-mid-case', 'line', 'roads', { filter: MID, layout: round, paint: { 'line-color': v.roadCase, 'line-opacity': zoomedOutFade(v.caseOpacity), 'line-width': z(7, 0.5, 10, 1.3, 14, 4.5, 16, 8) } }),
      layer('roads-major-case', 'line', 'roads', { filter: MAJOR, layout: round, paint: { 'line-color': v.roadCase, 'line-opacity': zoomedOutFade(v.caseOpacity), 'line-width': z(6, 0.8, 10, 2, 14, 6.5, 16, 11) } }),
      layer('roads-mid', 'line', 'roads', { minzoom: 9.5, filter: MID, layout: round, paint: { 'line-color': v.roadMid, 'line-opacity': zoomedOutFade(), 'line-width': z(10, 0.4, 14, 3, 16, 6) } }),
      layer('roads-major', 'line', 'roads', { minzoom: 9.5, filter: MAJOR, layout: round, paint: { 'line-color': v.roadMajor, 'line-opacity': zoomedOutFade(), 'line-width': z(10, 0.8, 14, 4.5, 16, 8.5) } }),
      layer('lifts', 'line', 'roads', { filter: kindIs('aerialway'), paint: { 'line-color': '#D11F2E', 'line-width': 1.6, 'line-dasharray': [2, 1] } }),
      { id: 'contour-minor', ...contour(false), paint: { 'line-color': RELIEF.contour.minor, 'line-width': RELIEF.contour.minorWidth, 'line-opacity': FADE_AT_ZOOM } },
      { id: 'contour-major', ...contour(true), paint: { 'line-color': RELIEF.contour.major, 'line-width': RELIEF.contour.majorWidth, 'line-opacity': FADE_AT_ZOOM } },
      // l'altitude sur les seules courbes des 500 m, une fois tous les 500 px le long de la ligne
      { id: 'contour-label', type: 'symbol', source: 'contours', 'source-layer': 'contours', filter: ['==', ['%', ['get', 'ele'], 500], 0],
        layout: { 'symbol-placement': 'line', 'symbol-spacing': 500, 'text-max-angle': 80, 'text-size': BG_TEXT, 'text-field': ['concat', ['number-format', ['get', 'ele'], {}], ' m'], 'text-font': FONT_R },
        paint: { 'text-color': RELIEF.contour.label, 'text-halo-color': 'rgba(255,255,255,0.85)', 'text-halo-width': 1.2, 'text-opacity': FADE_AT_ZOOM } },
      // peu de villages : les sommets restent au-dessus
      layer('places', 'symbol', 'places', {
        filter: PLACES,
        layout: {
          'text-field': nameField(), 'text-font': ['match', ['get', 'kind_detail'], 'village', ['literal', FONT_R], ['literal', FONT_B]],
          'text-size': BG_TEXT, 'text-padding': 12, 'symbol-sort-key': ['-', 20, ['coalesce', ['get', 'population_rank'], 0]],
        },
        paint: { 'text-color': v.place, 'text-halo-color': halo, 'text-halo-width': 1.4 },
      }),
      layer('water-names', 'symbol', 'water', {
        filter: ['all', ['==', ['geometry-type'], 'Point'], ['has', 'name']],
        layout: { 'text-field': nameField(), 'text-font': ['literal', ['Noto Sans Italic']], 'text-size': BG_TEXT },
        paint: { 'text-color': v.waterName, 'text-halo-color': halo, 'text-halo-width': 1.2 },
      }),
      // sommets, cols et volcans à partir du zoom 11 : l'icône sur le sommet, l'altitude à sa droite, le nom dessous
      layer('peaks', 'symbol', 'pois', {
        minzoom: 11, filter: ['all', ['match', ['get', 'kind'], ['peak', 'volcano', 'saddle'], true, false], ['has', 'elevation']],
        layout: {
          'icon-image': 'peak', 'icon-anchor': 'center', 'icon-size': atZoom(1),
          'text-field': ['concat', ['to-string', ['round', ['to-number', ['get', 'elevation'], 0]]], ' m', '\n', nameField()],
          'text-font': FONT_B, 'text-size': BG_TEXT, 'text-anchor': 'top-left', 'text-justify': 'left', 'text-offset': [0.8, -0.23],
          'symbol-sort-key': ['-', 0, ['to-number', ['get', 'elevation'], 0]],
        },
        paint: { 'text-color': '#2A1E12', 'text-halo-color': halo, 'text-halo-width': 1.6 },
      }),
    ],
  };
}

/** les icônes du fond et des sites, dessinées comme dans l'appli (icons.ts) : le sommet, le décollage (un rond marron et
 *  une voile blanche), l'atterrissage (une cible verte), les flèches des balises ; faites quand une couche les demande */
const MAP_ICON_PR = 2;
function mapIcon(size, draw) {
  const c = document.createElement('canvas');
  c.width = c.height = size * MAP_ICON_PR;
  const ctx = c.getContext('2d');
  ctx.scale(MAP_ICON_PR, MAP_ICON_PR);
  ctx.translate(size / 2, size / 2);
  draw(ctx);
  return ctx.getImageData(0, 0, c.width, c.height);
}
const MAP_ICONS = {
  peak: () => mapIcon(16, ctx => {
    ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.moveTo(-4.2, 7); ctx.lineTo(0, 0); ctx.lineTo(1.7, 3.2); ctx.lineTo(2.9, 2.2); ctx.lineTo(5.2, 7); ctx.closePath();
    ctx.strokeStyle = '#FFFFFF'; ctx.lineWidth = 1.4; ctx.stroke();
    ctx.fillStyle = '#5C4632'; ctx.fill();
    ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(1, 1.9); ctx.lineTo(0.3, 1.5); ctx.lineTo(-0.4, 2.1); ctx.lineTo(-1.2, 2); ctx.closePath();
    ctx.fillStyle = '#FFFFFF'; ctx.fill();
  }),
  takeoff: () => mapIcon(24, ctx => {
    const TAU = Math.PI * 2;
    ctx.beginPath(); ctx.arc(0, 0, 9.5, 0, TAU);
    ctx.strokeStyle = '#FFFFFF'; ctx.lineWidth = 2.4; ctx.stroke(); ctx.fillStyle = '#5C4632'; ctx.fill();
    ctx.beginPath();
    ctx.ellipse(0, -0.26, 6.8, 5.1, 0, Math.PI * 1.08, Math.PI * 1.92);
    ctx.ellipse(0, 1.78, 5.85, 4.22, 0, Math.PI * 1.9, Math.PI * 1.1, true);
    ctx.closePath(); ctx.fillStyle = '#FFFFFF'; ctx.fill();
    ctx.beginPath(); ctx.moveTo(-4, -1.5); ctx.lineTo(0, 4); ctx.lineTo(4, -1.5);
    ctx.strokeStyle = '#FFFFFF'; ctx.lineWidth = 1; ctx.stroke();
    ctx.beginPath(); ctx.arc(0, 4.6, 1.6, 0, TAU); ctx.fill();
  }),
  // la cible verte de l'appli (« atteignable ») : la carte ne calcule pas d'arrivée, l'atterrissage a sa couleur ordinaire
  landing: () => mapIcon(24, ctx => {
    const TAU = Math.PI * 2, color = '#00873F';
    ctx.beginPath(); ctx.arc(0, 0, 8.5, 0, TAU);
    ctx.fillStyle = color; ctx.strokeStyle = '#FFFFFF'; ctx.lineWidth = 3; ctx.stroke(); ctx.fill();
    ctx.beginPath(); ctx.arc(0, 0, 8.5, 0, TAU); ctx.strokeStyle = '#000000'; ctx.lineWidth = 1.2; ctx.stroke();
    ctx.beginPath(); ctx.arc(0, 0, 5, 0, TAU); ctx.strokeStyle = '#FFFFFF'; ctx.lineWidth = 1.8; ctx.stroke();
    ctx.beginPath(); ctx.arc(0, 0, 1.9, 0, TAU); ctx.fillStyle = '#FFFFFF'; ctx.fill();
  }),
};
// les balises météo : une flèche dans le sens où va le vent (tournée sur la carte), un anneau par calme ; vert, orange
// au-dessus de 15 km/h (rafales 25), rouge au-dessus de 25 (rafales 35), gris pour une mesure de plus de 45 min
const WS_COLORS = { green: '#00873F', orange: '#E08A00', red: '#CC1F1F', old: '#8A8A8A', calm: '#00873F' };
for (const [cls, color] of Object.entries(WS_COLORS)) MAP_ICONS['ws-' + cls] = () => mapIcon(24, ctx => {
  ctx.fillStyle = color; ctx.strokeStyle = '#FFFFFF'; ctx.lineWidth = 2; ctx.lineJoin = 'round';
  ctx.beginPath();
  if (cls === 'calm') ctx.arc(0, 0, 5, 0, Math.PI * 2);
  else { ctx.moveTo(0, -10.5); ctx.lineTo(6.5, -1.5); ctx.lineTo(2, -1.5); ctx.lineTo(2, 9.5); ctx.lineTo(-2, 9.5); ctx.lineTo(-2, -1.5); ctx.lineTo(-6.5, -1.5); ctx.closePath(); }
  ctx.stroke(); ctx.fill();
  if (cls === 'calm') { ctx.fillStyle = '#FFFFFF'; ctx.beginPath(); ctx.arc(0, 0, 1.8, 0, Math.PI * 2); ctx.fill(); }
});
function addMapImages(map) {
  addLoading(map);
  warmFond(map);
  resolveImages(map, id => {
    const make = MAP_ICONS[id];
    if (make && !map.hasImage(id)) map.addImage(id, make(), { pixelRatio: MAP_ICON_PR });
  });
}

/** fait une image quand une couche la demande : make(id) l'ajoute à la carte si elle est à lui. MapLibre 6.20 demande
 *  l'image à setMissingStyleImageResolver avant de dessiner ; l'événement styleimagemissing ne vient qu'après, l'icône
 *  manquait alors jusqu'au dessin suivant. Une seule fonction par carte : les pages en enregistrent plusieurs */
function resolveImages(map, make) {
  if (typeof map.setMissingStyleImageResolver !== 'function') { map.on('styleimagemissing', e => make(String(e.id))); return; }
  if (!map.__imageMakers) {
    map.__imageMakers = [];
    map.setMissingStyleImageResolver(id => { for (const f of map.__imageMakers) f(String(id)); });
  }
  map.__imageMakers.push(make);
}

// ── données posées sur la carte, sans la bloquer ──────────────────────────────────────────────────────────────────────
/** points (sommets) envoyés à la fois au plus, et l'attente la plus longue quand la carte bouge (ms) */
const FEED_POINTS = 6000, FEED_WAIT_MS = 2000;
/**
 * ajoute des objets à une source geojson, par petits lots et de préférence carte immobile. Un setData renvoyait tout au
 * moteur à chaque paquet arrivé et à chaque déplacement (le pilote, 16/12/2026 : « la carte rame beaucoup » : jusqu'à
 * 0,4 s de blocage d'un coup, mesuré) ; ici chaque objet ne part qu'une fois, et seules ses tuiles sont refaites.
 * Chaque objet a un `id` (nombre) unique dans sa source, qui commence vide. feed.clear() la vide.
 */
function sourceFeed(map, source) {
  const queue = [];
  let running = false, gen = 0;
  const size = g => (g.type === 'Point' ? 1 : g.type === 'LineString' ? g.coordinates.length : g.coordinates.flat(g.type === 'MultiPolygon' ? 2 : 1).length);
  const pause = ms => new Promise(ok => setTimeout(ok, ms));
  async function run() {
    running = true;
    while (queue.length) {
      for (const t0 = performance.now(); map.isMoving() && performance.now() - t0 < FEED_WAIT_MS;) await pause(80);
      const add = [], g = gen;
      for (let n = 0; queue.length && n < FEED_POINTS;) { const f = queue.shift(); n += size(f.geometry); add.push(f); }
      const s = map.getSource(source);
      if (!s) break;
      if (add.length && g === gen) await s.updateData({ add });
      await pause(16);
    }
    running = false;
  }
  return {
    add(features) { for (const f of features) queue.push(f); if (queue.length && !running) void run(); },
    clear() { gen++; queue.length = 0; void map.getSource(source)?.setData({ type: 'FeatureCollection', features: [] }); },
  };
}

/** temps entre deux recherches de ce qui est sous la souris (ms) */
const HOVER_MS = 80;
/**
 * le curseur au-dessus des couches `layers` ; `extra` (point) → un curseur ou '' pour ce qui n'est pas une couche (les
 * pilotes en 3D). Une seule recherche pour toutes les couches, et aucune pendant que la carte bouge : avec un
 * mouseenter par couche, MapLibre en faisait une vingtaine à chaque mouvement de la souris, même en glissant la carte.
 */
function hoverCursor(map, layers, cursor, extra) {
  let h = map.__hover;
  if (!h) {
    h = map.__hover = { cursors: new Map(), extra: [] };
    let pt = null, timer = 0;
    const look = () => {
      timer = 0;
      if (!pt || map.isMoving()) return;
      let c = h.extra.map(f => f(pt)).find(Boolean) ?? '';
      if (!c) {
        const ids = [...h.cursors.keys()].filter(id => map.getLayer(id));
        const f = ids.length ? map.queryRenderedFeatures(pt, { layers: ids })[0] : null;
        c = f ? h.cursors.get(f.layer.id) : '';
      }
      map.getCanvas().style.cursor = c;
    };
    map.on('mousemove', e => { pt = e.point; if (!timer) timer = setTimeout(look, HOVER_MS); });
    map.on('mouseout', () => { pt = null; });
  }
  for (const id of layers) h.cursors.set(id, cursor);
  if (extra) h.extra.push(extra);
}

/** le bouton 2D / 3D de la carte ; à plat d'office (le pilote, 10/12 : la 3D fait ramer les PC), la 3D seulement si
 *  on l'a choisie avec le bouton dans ce navigateur. Nouvelle clé : l'ancienne (opn.view3d) valait '1' sans qu'on ait
 *  rien choisi, puisqu'elle était écrite dès l'ouverture */
class View3d {
  onAdd(map) {
    this.map = map;
    map.getContainer().style.background = GROUND;
    this.box = document.createElement('div');
    this.box.className = 'maplibregl-ctrl maplibregl-ctrl-group';
    this.btn = document.createElement('button');
    this.btn.type = 'button';
    this.btn.className = 'view3d';
    this.btn.addEventListener('click', () => {
      this.set(!this.on);
      try { localStorage.setItem(VIEW3D_KEY, this.on ? '1' : '0'); } catch { /* stockage fermé */ }
    });
    this.box.append(this.btn);
    let saved = null;
    try { saved = localStorage.getItem(VIEW3D_KEY); } catch { /* stockage fermé */ }
    const start = () => this.set(saved === '1', true);
    // dès que le style est lu : avec 'load' la carte se chargeait d'abord à plat, puis une 2e fois inclinée
    map.once('style.load', start);
    return this.box;
  }
  onRemove() { this.box.remove(); }
  set(on, first = false) {
    this.on = on;
    this.onChange?.(on);
    this.btn.textContent = on ? '2D' : '3D';
    this.btn.title = on ? 'Revenir à la carte à plat' : 'Relief en 3D';
    this.map.setTerrain(on ? { source: 'dem-3d', exaggeration: EXAGGERATION } : null);
    // au chargement, une vue 3D déjà inclinée (adresse de la page) reste comme elle est ; à plat, toujours droite
    if (!first || !on || !this.map.getPitch()) this.map.easeTo({ pitch: on ? PITCH_3D : 0, duration: first ? 0 : 700 });
  }
}

// ── chargement ──────────────────────────────────────────────────────────────────────────────────────────────────────
// Au premier affichage, « Chargement de la carte… » au milieu jusqu'à ce que la carte soit dessinée ; ensuite un petit
// « Chargement… » en haut quand des tuiles ou des données (obstacles, sites, balises, espaces aériens) se font attendre
// plus de BUSY_DELAY_MS, pour qu'une carte lente ne paraisse pas figée.
const BUSY_DELAY_MS = 350;
let loadingState = null;
/** une lecture des couches de la page (fetch…) : le petit « Chargement… » tant qu'elle n'est pas finie */
function mapBusy(p) {
  const s = loadingState;
  if (!s) return p;
  s.pending++; s.refresh();
  return Promise.resolve(p).finally(() => { s.pending--; s.refresh(); });
}
function addLoading(map) {
  const fr = /^fr/i.test(navigator.language);
  if (!document.getElementById('map-loading-css')) {
    const css = document.createElement('style');
    css.id = 'map-loading-css';
    css.textContent = `
.map-loading{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;z-index:5;pointer-events:none;transition:opacity .4s}
.map-loading.done{opacity:0}
.map-loading>div,.map-busy{display:flex;align-items:center;gap:10px;background:rgba(255,255,255,.94);color:#1d2330;border-radius:999px;box-shadow:0 2px 10px rgba(0,0,0,.18);font:600 14px/1.2 system-ui,sans-serif}
.map-loading>div{padding:12px 18px}
.map-busy{position:absolute;top:10px;left:50%;transform:translateX(-50%);padding:6px 12px;font-size:12.5px;z-index:5;pointer-events:none;opacity:0;transition:opacity .25s}
.map-busy.on{opacity:1}
.map-spin{width:16px;height:16px;border:2.5px solid #c9d2dc;border-top-color:#0b6bcb;border-radius:50%;animation:map-spin .8s linear infinite;flex:none}
.map-busy .map-spin{width:12px;height:12px;border-width:2px}
@keyframes map-spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.map-spin{animation-duration:2.4s}}`;
    document.head.append(css);
  }
  const box = map.getContainer();
  const pill = (cls, text) => {
    const d = document.createElement('div');
    d.className = cls;
    d.setAttribute('role', 'status');
    const inner = cls === 'map-loading' ? document.createElement('div') : d;
    const spin = document.createElement('span');
    spin.className = 'map-spin';
    inner.append(spin, text);
    if (inner !== d) d.append(inner);
    box.append(d);
    return d;
  };
  const big = pill('map-loading', fr ? 'Chargement de la carte…' : 'Loading the map…');
  const small = pill('map-busy', fr ? 'Chargement…' : 'Loading…');
  // la carte ne s'arrête pas toujours (3D, pilotes qui bougent) : « occupée » = des tuiles pas encore là, pas l'absence
  // d'idle ; le grand message part au premier dessin complet ('load'), au plus tard FIRST_MAX_MS après le premier dessin
  let first = true, timer = 0, due = 0;
  const busy = () => s.pending > 0 || !map.areTilesLoaded();
  const s = loadingState = {
    map,
    pending: 0,
    refresh() {
      if (first) return;
      if (!busy()) { clearTimeout(timer); timer = 0; small.classList.remove('on'); return; }
      if (!timer && !small.classList.contains('on')) timer = setTimeout(() => { timer = 0; if (busy()) small.classList.add('on'); }, BUSY_DELAY_MS);
    },
  };
  const ready = () => {
    if (!first) return;
    first = false;
    big.classList.add('done');
    setTimeout(() => big.remove(), 500);
    s.refresh();
  };
  map.once('load', ready);
  map.once('render', () => setTimeout(ready, FIRST_MAX_MS));
  // au plus 8 fois par seconde : chaque tuile donne plusieurs événements, et chaque lecture passe toutes les tuiles en revue
  const soon = () => { if (!due) due = setTimeout(() => { due = 0; s.refresh(); }, 125); };
  for (const ev of ['dataloading', 'data', 'idle', 'render']) map.on(ev, soon);
}
const FIRST_MAX_MS = 6000;
