// Les obstacles aériens sur la carte publique et le lien de suivi : lignes électriques, câbles (remontées, câbles de transport, tyroliennes),
// antennes et éoliennes, mis en évidence en rouge vif sur un liseré blanc, dans un halo rouge. Ce sont les paquets de
// l'appli WS Nav : OpenStreetMap par carré de 1°, refaits chaque semaine depuis Geofabrik, plus ceux de l'OFAC en Suisse
// (dossier ch/), à l'adresse OBSTACLES_URL du serveur (GET /api/v1 : obstacles). Lus à partir du zoom MIN_Z, pour les
// carrés vus seulement (les plus proches du centre d'abord), et gardés en mémoire le temps de la page.
//   index.json   { v, date, cells: { "45_6": empreinte | "" } }   "" = carré couvert, rien dedans
//   45_6.json    { v, date, o: [[type, id, hauteur | null, nom, [lat, lon, dlat, dlon…] en 1e-5°, sommets?]] }
'use strict';

class ObstacleLayer {
  /** zoom à partir duquel les obstacles sont lus et dessinés (un carré de 1° pèse 100 à 200 ko compressé) */
  static MIN_Z = 9;
  /** carrés lus à la fois au plus : en 3D inclinée la vue va jusqu'à l'horizon */
  static MAX_PACKS = 12;
  /** carrés gardés en mémoire */
  static KEEP = 40;
  static LAYERS = ['ob-glow', 'ob-glow-pt', 'ob-minor-casing', 'ob-minor', 'ob-casing', 'ob-hv', 'ob-cable', 'ob-pt'];

  /**
   * @param map    la carte MapLibre, déjà chargée
   * @param base   l'adresse des paquets (finit par /)
   * @param opt.before  la couche sous laquelle les poser (les pilotes et leurs traces restent dessus)
   * @param opt.busy    (point) => true quand un clic à cet endroit est pour autre chose (un pilote)
   */
  constructor(map, base, opt = {}) {
    this.map = map;
    this.base = base.endsWith('/') ? base : base + '/';
    this.busy = opt.busy ?? (() => false);
    this.fr = /^fr/i.test(navigator.language);
    /** « osm:45_6 » → { h, features } ; ceux en cours de lecture dans loading */
    this.packs = new Map();
    this.loading = new Map();
    this.idx = {};
    this.shown = '';
    this.addImages();
    this.addLayers(opt.before);
    Promise.all(['osm', 'ch'].map(s => this.index(s))).then(() => this.update());
    map.on('moveend', () => this.update());
    map.on('click', e => this.click(e));
    for (const id of ObstacleLayer.LAYERS) {
      map.on('mouseenter', id, () => { map.getCanvas().style.cursor = 'help'; });
      map.on('mouseleave', id, () => { map.getCanvas().style.cursor = ''; });
    }
  }

  async index(s) {
    try {
      const r = await fetch(this.base + (s === 'ch' ? 'ch/' : '') + 'index.json', { cache: 'no-cache' });
      const j = r.ok ? await r.json() : null;
      this.idx[s] = j && typeof j.cells === 'object' ? j.cells : {};
    } catch { this.idx[s] = {}; }
  }

  /** les carrés vus, les plus proches du centre d'abord */
  wanted() {
    const m = this.map;
    if (m.getZoom() < ObstacleLayer.MIN_Z) return [];
    const b = m.getBounds(), c = m.getCenter(), cos = Math.cos(c.lat * Math.PI / 180);
    const out = [];
    for (let la = Math.floor(Math.max(-90, b.getSouth())); la <= Math.floor(Math.min(89.999, b.getNorth())); la++)
      for (let lo = Math.floor(b.getWest()); lo <= Math.floor(b.getEast()); lo++)
        out.push({ id: `${la}_${((lo + 180) % 360 + 360) % 360 - 180}`, d: Math.hypot(la + 0.5 - c.lat, (lo + 0.5 - c.lng) * cos) });
    return out.sort((a, b) => a.d - b.d).slice(0, ObstacleLayer.MAX_PACKS).map(x => x.id);
  }

  async update() {
    const keys = [];
    for (const id of this.wanted()) for (const s of ['osm', 'ch']) {
      const h = this.idx[s]?.[id];
      if (h) keys.push({ key: `${s}:${id}`, url: this.base + (s === 'ch' ? 'ch/' : '') + id + '.json?v=' + encodeURIComponent(h), h });
    }
    // les carrés de la vue d'à présent : un paquet arrivé après un déplacement se dessine dans la nouvelle vue
    this.keys = keys;
    this.draw(keys);
    const todo = keys.filter(k => this.packs.get(k.key)?.h !== k.h && !this.loading.has(k.key));
    if (!todo.length) return;
    // quatre à la fois, dessinés dès qu'ils arrivent
    let i = 0;
    const next = async () => {
      while (i < todo.length) {
        const k = todo[i++];
        const p = this.read(k).finally(() => this.loading.delete(k.key));
        this.loading.set(k.key, p);
        await p;
        this.drawSoon();
      }
    };
    await Promise.all([next(), next(), next(), next()]);
    this.forget(this.keys);
  }

  async read(k) {
    try {
      const r = await mapBusy(fetch(k.url));
      if (!r.ok) return;
      const pack = await mapBusy(r.json());
      this.packs.delete(k.key);
      this.packs.set(k.key, { h: k.h, features: ObstacleLayer.decode(pack) });
    } catch { /* réseau coupé : redemandé au prochain déplacement */ }
  }

  /** au-delà de KEEP carrés, les plus anciens qui ne sont plus vus sont oubliés */
  forget(keys) {
    const now = new Set(keys.map(k => k.key));
    for (const key of this.packs.keys()) {
      if (this.packs.size <= ObstacleLayer.KEEP) break;
      if (!now.has(key)) this.packs.delete(key);
    }
  }

  /** les obstacles des carrés vus, chacun une fois (une ligne qui traverse des carrés est dans chacun d'eux) */
  /** les paquets arrivés ensemble redessinés en une fois : chaque setData refait tout le découpage dans le worker de
   *  MapLibre, un par paquet le bloquait plusieurs secondes (tuiles du fond en attente) */
  drawSoon() {
    if (this.drawTimer) return;
    this.drawTimer = setTimeout(() => { this.drawTimer = 0; this.draw(this.keys); }, 400);
  }

  draw(keys) {
    const have = keys.filter(k => this.packs.has(k.key));
    const sig = have.map(k => k.key + k.h).join(',');
    if (sig === this.shown) return;
    this.shown = sig;
    const seen = new Set(), features = [];
    for (const k of have) for (const f of this.packs.get(k.key).features) {
      const u = k.key.slice(0, 3) + f.properties.k + f.properties.id;
      if (seen.has(u)) continue;
      seen.add(u);
      features.push(f);
    }
    this.map.getSource('obstacles')?.setData({ type: 'FeatureCollection', features });
  }

  static decode(pack) {
    if (pack?.v !== 1 || !Array.isArray(pack.o)) return [];
    const out = [];
    for (const [k, id, h, n, c] of pack.o) {
      if (!Array.isArray(c)) continue;
      const pts = [];
      let la = 0, lo = 0;
      for (let i = 0; i + 1 < c.length; i += 2) { la += c[i]; lo += c[i + 1]; pts.push([lo / 1e5, la / 1e5]); }
      const point = k === 'mast' || k === 'wind';
      if (!pts.length || (!point && pts.length < 2)) continue;
      out.push({
        type: 'Feature',
        geometry: point ? { type: 'Point', coordinates: pts[0] } : { type: 'LineString', coordinates: pts },
        properties: { k, id, h: typeof h === 'number' ? h : null, n: typeof n === 'string' ? n : '' },
      });
    }
    return out;
  }

  // ── dessin ─────────────────────────────────────────────────────────────────────────────────────────────────────

  /** antenne (pylône rouge) et éolienne, sur un liseré blanc : les mêmes que dans l'appli */
  addImages() {
    const R = 2;
    const icon = (size, draw) => {
      const c = document.createElement('canvas');
      c.width = c.height = size * R;
      const x = c.getContext('2d');
      x.scale(R, R); x.translate(size / 2, size / 2); x.lineCap = 'round'; x.lineJoin = 'round';
      x.strokeStyle = '#FFFFFF'; x.lineWidth = 4.5; draw(x);
      x.strokeStyle = '#E0001B'; x.lineWidth = 2.2; draw(x);
      return x.getImageData(0, 0, size * R, size * R);
    };
    const mast = x => { x.beginPath(); x.moveTo(-5, 9); x.lineTo(0, -9); x.lineTo(5, 9); x.moveTo(-3, 3); x.lineTo(3, 3); x.stroke(); };
    const wind = x => {
      x.beginPath(); x.moveTo(0, 10); x.lineTo(0, -2);
      for (const a of [0, 120, 240]) { const r = (a - 90) * Math.PI / 180; x.moveTo(0, -2); x.lineTo(Math.cos(r) * 9, -2 + Math.sin(r) * 9); }
      x.stroke();
    };
    if (!this.map.hasImage('ob-mast')) this.map.addImage('ob-mast', icon(24, mast), { pixelRatio: R });
    if (!this.map.hasImage('ob-wind')) this.map.addImage('ob-wind', icon(24, wind), { pixelRatio: R });
  }

  addLayers(before) {
    const m = this.map;
    m.addSource('obstacles', {
      type: 'geojson', data: { type: 'FeatureCollection', features: [] }, tolerance: 0.2, maxzoom: 14,
      attribution: 'Obstacles © OpenStreetMap · OFAC',
    });
    const z = (...stops) => ['interpolate', ['linear'], ['zoom'], ...stops];
    const kind = (...k) => ['match', ['get', 'k'], k, true, false];
    const line = ['==', ['geometry-type'], 'LineString'], point = ['==', ['geometry-type'], 'Point'];
    const big = ['all', line, kind('hv', 'lift', 'goods', 'zip')], cables = kind('lift', 'goods', 'zip');
    const round = { 'line-cap': 'round', 'line-join': 'round' };
    const add = l => m.addLayer({ source: 'obstacles', ...l }, before && m.getLayer(before) ? before : undefined);
    // le halo rouge : il fait sortir les obstacles du relief et des forêts, même dézoomé
    add({ id: 'ob-glow', type: 'line', filter: big, layout: round, paint: { 'line-color': '#FF2A2A', 'line-opacity': 0.32, 'line-width': z(9, 6, 14, 16), 'line-blur': z(9, 3, 14, 6) } });
    add({ id: 'ob-glow-pt', type: 'circle', minzoom: 11, filter: point, paint: { 'circle-color': '#FF2A2A', 'circle-opacity': 0.3, 'circle-radius': z(11, 8, 14, 14), 'circle-blur': 0.35 } });
    // les petites lignes électriques (villages, fermes) : innombrables, seulement de près et sans halo
    add({ id: 'ob-minor-casing', type: 'line', minzoom: 11.5, filter: kind('line'), layout: round, paint: { 'line-color': '#FFFFFF', 'line-opacity': 0.85, 'line-width': z(11.5, 2, 14, 4) } });
    add({ id: 'ob-minor', type: 'line', minzoom: 11.5, filter: kind('line'), layout: round, paint: { 'line-color': '#E0001B', 'line-width': z(11.5, 0.9, 14, 1.8) } });
    // haute tension en trait plein, câbles en tirets, sur un liseré blanc
    add({ id: 'ob-casing', type: 'line', filter: big, layout: round, paint: { 'line-color': '#FFFFFF', 'line-opacity': 0.9, 'line-width': z(9, 2.6, 14, 6.5) } });
    add({ id: 'ob-hv', type: 'line', filter: ['all', line, kind('hv')], layout: round, paint: { 'line-color': '#E0001B', 'line-width': z(9, 1.4, 14, 3.4) } });
    add({ id: 'ob-cable', type: 'line', filter: ['all', line, cables], paint: { 'line-color': '#E0001B', 'line-width': z(9, 1.4, 14, 3.4), 'line-dasharray': [2.5, 1.2] } });
    add({
      id: 'ob-pt', type: 'symbol', minzoom: 11, filter: point,
      layout: { 'icon-image': ['concat', 'ob-', ['get', 'k']], 'icon-size': z(11, 0.7, 14, 1), 'icon-allow-overlap': true },
    });
  }

  // ── fiche au clic ──────────────────────────────────────────────────────────────────────────────────────────────

  click(e) {
    // un décollage, un atterrissage ou une balise sous le doigt a sa propre fiche (sites.js, stations.js)
    if (this.busy(e.point) || (typeof SiteLayer === 'function' && SiteLayer.under(this.map, e.point).length) || (typeof StationLayer === 'function' && StationLayer.under(this.map, e.point).length)) return;
    const p = e.point, r = 6;
    const layers = ObstacleLayer.LAYERS.filter(id => this.map.getLayer(id));
    const f = this.map.queryRenderedFeatures([[p.x - r, p.y - r], [p.x + r, p.y + r]], { layers })[0];
    if (!f) return;
    const P = f.properties;
    const KIND = this.fr
      ? { hv: 'Ligne haute tension', line: 'Ligne électrique', lift: 'Remontée mécanique', goods: 'Câble de transport', zip: 'Tyrolienne', mast: 'Antenne, pylône', wind: 'Éolienne' }
      : { hv: 'High-voltage line', line: 'Power line', lift: 'Cable car, ski lift', goods: 'Goods cable', zip: 'Zip line', mast: 'Mast, tower', wind: 'Wind turbine' };
    // les noms viennent d'OpenStreetMap : en texte, jamais en HTML
    const box = document.createElement('div');
    box.className = 'ob-pop';
    const b = document.createElement('strong');
    b.textContent = KIND[P.k] ?? P.k;
    box.append(b);
    if (P.n) box.append(document.createElement('br'), P.n);
    const h = Number(P.h);
    if (P.h !== null && P.h !== 'null' && Number.isFinite(h) && h > 0) box.append(document.createElement('br'), (this.fr ? 'Hauteur ' : 'Height ') + Math.round(h) + ' m');
    new maplibregl.Popup({ closeButton: false, maxWidth: '240px' }).setLngLat(e.lngLat).setDOMContent(box).addTo(this.map);
  }
}
