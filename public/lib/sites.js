// Les décollages et les atterrissages de vol libre sur les cartes du serveur (carte publique, lien de suivi), comme dans
// l'appli WS Nav : ceux d'OpenStreetMap (sport=free_flying, free_flying:site=takeoff|landing), en paquets par carré de 1°
// refaits chaque semaine, à l'adresse SITES_URL du serveur (GET /api/v1 : sites). Le décollage : un rond marron et une
// voile blanche, son altitude dessous à partir du zoom 10 ; l'atterrissage : une cible verte (basemap.js, addMapImages).
// Lus à partir du zoom MIN_Z, pour les carrés vus seulement, et gardés en mémoire le temps de la page. Un clic donne la
// fiche du site (en texte, jamais en HTML).
//   index.json   { v, date, cells: { "45_6": empreinte | "" } }   "" = carré couvert, rien dedans
//   45_6.json    { v, date, s: [[t | l, lat, lon, altitude | null, nom OpenStreetMap]] }
'use strict';

class SiteLayer {
  /** zoom à partir duquel les sites sont lus et dessinés (celui de l'appli) */
  static MIN_Z = 8.5;
  /** carrés lus à la fois au plus (un carré pèse quelques ko) */
  static MAX_PACKS = 16;
  /** carrés gardés en mémoire */
  static KEEP = 80;
  static LAYERS = ['site-landing', 'site-takeoff'];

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
    this.packs = new Map();
    this.loading = new Map();
    this.idx = null;
    this.shown = '';
    this.addLayers(opt.before);
    this.index().then(() => this.update());
    map.on('moveend', () => this.update());
    map.on('click', e => this.click(e));
    for (const id of SiteLayer.LAYERS) {
      map.on('mouseenter', id, () => { map.getCanvas().style.cursor = 'pointer'; });
      map.on('mouseleave', id, () => { map.getCanvas().style.cursor = ''; });
    }
  }

  async index() {
    try {
      const r = await fetch(this.base + 'index.json', { cache: 'no-cache' });
      const j = r.ok ? await r.json() : null;
      this.idx = j && typeof j.cells === 'object' ? j.cells : {};
    } catch { this.idx = {}; }
  }

  /** les carrés vus, les plus proches du centre d'abord */
  wanted() {
    const m = this.map;
    if (m.getZoom() < SiteLayer.MIN_Z) return [];
    const b = m.getBounds(), c = m.getCenter(), cos = Math.cos(c.lat * Math.PI / 180);
    const out = [];
    for (let la = Math.floor(Math.max(-90, b.getSouth())); la <= Math.floor(Math.min(89.999, b.getNorth())); la++)
      for (let lo = Math.floor(b.getWest()); lo <= Math.floor(b.getEast()); lo++)
        out.push({ id: `${la}_${((lo + 180) % 360 + 360) % 360 - 180}`, d: Math.hypot(la + 0.5 - c.lat, (lo + 0.5 - c.lng) * cos) });
    return out.sort((a, b) => a.d - b.d).slice(0, SiteLayer.MAX_PACKS).map(x => x.id);
  }

  async update() {
    if (!this.idx) return;
    const keys = [];
    for (const id of this.wanted()) {
      const h = this.idx[id];
      if (h) keys.push({ key: id, url: this.base + id + '.json?v=' + encodeURIComponent(h), h });
    }
    this.keys = keys;
    this.draw(keys);
    const todo = keys.filter(k => this.packs.get(k.key)?.h !== k.h && !this.loading.has(k.key));
    if (!todo.length) return;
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
      this.packs.set(k.key, { h: k.h, features: SiteLayer.decode(pack) });
    } catch { /* réseau coupé : redemandé au prochain déplacement */ }
  }

  forget(keys) {
    const now = new Set(keys.map(k => k.key));
    for (const key of this.packs.keys()) {
      if (this.packs.size <= SiteLayer.KEEP) break;
      if (!now.has(key)) this.packs.delete(key);
    }
  }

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
    this.map.getSource('sites')?.setData({ type: 'FeatureCollection', features: have.flatMap(k => this.packs.get(k.key).features) });
  }

  static decode(pack) {
    if (!pack || !Array.isArray(pack.s)) return [];
    const out = [];
    for (const x of pack.s) {
      if (!Array.isArray(x) || (x[0] !== 't' && x[0] !== 'l') || typeof x[1] !== 'number' || typeof x[2] !== 'number') continue;
      const [k, lat, lon, ele, osm] = x;
      const alt = typeof ele === 'number' && Number.isFinite(ele) ? Math.round(ele) : null;
      out.push({
        type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] },
        properties: { k, alt, altText: alt === null ? '' : alt + ' m', name: typeof osm === 'string' && osm ? shortSiteName(osm) : '', osm: typeof osm === 'string' ? osm : '' },
      });
    }
    return out;
  }

  addLayers(before) {
    const m = this.map;
    m.addSource('sites', { type: 'geojson', data: { type: 'FeatureCollection', features: [] }, maxzoom: 14, attribution: 'Sites © OpenStreetMap' });
    const at = before && m.getLayer(before) ? before : undefined;
    // les atterrissages sous les décollages ; les icônes se cèdent la place (une vue inclinée n'en fait pas un mur)
    m.addLayer({
      id: 'site-landing', type: 'symbol', source: 'sites', minzoom: SiteLayer.MIN_Z, filter: ['==', ['get', 'k'], 'l'],
      layout: { 'icon-image': 'landing', 'icon-size': iconAtZoom(1), 'icon-allow-overlap': false },
    }, at);
    // l'altitude du décollage dessous, dans le marron foncé des sommets, à partir du zoom 10
    m.addLayer({
      id: 'site-takeoff', type: 'symbol', source: 'sites', minzoom: SiteLayer.MIN_Z, filter: ['==', ['get', 'k'], 't'],
      layout: {
        'icon-image': 'takeoff', 'icon-size': iconAtZoom(1), 'icon-allow-overlap': false,
        'text-field': ['step', ['zoom'], '', 10, ['get', 'altText']], 'text-font': FONT_B, 'text-size': MARK_TEXT, 'text-anchor': 'top', 'text-offset': [0, 0.8], 'text-optional': true,
      },
      paint: { 'text-color': '#2A1E12', 'text-halo-color': '#FFFFFF', 'text-halo-width': 2 },
    }, at);
  }

  /** true quand un site est sous ce point (les autres fiches lui laissent le clic) */
  static under(map, p, r = 8) {
    const layers = SiteLayer.LAYERS.filter(id => map.getLayer(id));
    return layers.length ? map.queryRenderedFeatures([[p.x - r, p.y - r], [p.x + r, p.y + r]], { layers }) : [];
  }

  click(e) {
    // une balise météo sous le doigt a sa propre fiche (stations.js)
    if (this.busy(e.point) || (typeof StationLayer === 'function' && StationLayer.under(this.map, e.point).length)) return;
    const f = SiteLayer.under(this.map, e.point)[0];
    if (!f) return;
    const P = f.properties;
    const kind = P.k === 't' ? (this.fr ? 'Décollage' : 'Take-off') : (this.fr ? 'Atterrissage' : 'Landing');
    const box = document.createElement('div');
    box.className = 'ob-pop';
    const b = document.createElement('strong');
    b.textContent = P.name ? `${kind} · ${P.name}` : kind;
    box.append(b);
    if (P.altText) box.append(document.createElement('br'), 'Altitude ' + P.altText);
    if (P.osm && P.osm !== P.name) box.append(document.createElement('br'), P.osm);
    // pour y aller : l'endroit dans Google Maps, qui donne l'itinéraire (le pilote, 09/12/2026)
    const [lon, lat] = f.geometry.coordinates;
    const a = document.createElement('a');
    a.href = `https://www.google.com/maps/search/?api=1&query=${lat.toFixed(6)},${lon.toFixed(6)}`;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.textContent = this.fr ? 'Ouvrir dans Google Maps' : 'Open in Google Maps';
    a.style.cssText = 'display:inline-block;margin-top:6px;font-weight:600;color:#0b6bcb';
    box.append(document.createElement('br'), a);
    new maplibregl.Popup({ closeButton: false, maxWidth: '260px' }).setLngLat(f.geometry.coordinates).setDOMContent(box).addTo(this.map);
  }
}

/** « Atterrissage parapente FFVL de Doussard » → « Doussard » (l'appli : src/nav/siteData.ts shortName) */
function shortSiteName(n) {
  const s = n.replace(/^((aire|zone|terrain|site)\s+(de\s+|d['’]\s*))?(atterr?iss?age|d[ée]collage|d[ée]co|att[ée]rr?o)s?\s+/i, '')
    .replace(/^(parapente|deltaplane|vol libre|delta|pente)\s+/i, '')
    .replace(/^(et delta\s+|et parapente\s+)/i, '')
    .replace(/^ffvl\s+/i, '')
    .replace(/^(de la |du |des |de l'|de l’|de |d'|d’)/i, '');
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : n;
}
