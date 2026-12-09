// Les balises météo sur les cartes du serveur (carte publique, lien de suivi), comme dans l'appli WS Nav
// (src/map/layers.ts « stations », src/nav/windStations.ts) : une flèche dans le sens où va le vent, à la couleur de sa
// force, « moyen/rafales » en km/h à côté, l'âge de la mesure de près quand elle a plus de 10 min. Lues au serveur
// (GET /api/v1/stations, qui lit winds.mobi et le serveur de balises) à partir du zoom MIN_Z, autour du centre de la vue,
// relues toutes les REFRESH_MS. Un clic donne la fiche de la balise : nom, réseau (la mention que sa licence demande),
// vent, heure de la mesure, altitude ; en texte, jamais en HTML.
'use strict';

class StationLayer {
  /** zoom à partir duquel les balises sont lues et dessinées (celui de l'appli) */
  static MIN_Z = 8;
  /** les balises sont relues ce temps après la dernière lecture (le serveur les garde 3 min) */
  static REFRESH_MS = 3 * 60e3;
  /** une mesure plus vieille est grise (l'appli : STALE_AGE), une plus jeune n'a pas d'âge écrit (STATION_FRESH_S) */
  static STALE_S = 45 * 60;
  static FRESH_S = 600;
  static LAYERS = ['stations'];

  /**
   * @param map    la carte MapLibre, déjà chargée
   * @param opt.before  la couche sous laquelle les poser (les pilotes et leurs traces restent dessus)
   * @param opt.busy    (point) => true quand un clic à cet endroit est pour autre chose (un pilote)
   */
  constructor(map, opt = {}) {
    this.map = map;
    this.busy = opt.busy ?? (() => false);
    this.fr = /^fr/i.test(navigator.language);
    this.list = [];
    this.at = null;
    this.seq = 0;
    this.addLayers(opt.before);
    map.on('moveend', () => this.update());
    map.on('click', e => this.click(e));
    map.on('mouseenter', 'stations', () => { map.getCanvas().style.cursor = 'pointer'; });
    map.on('mouseleave', 'stations', () => { map.getCanvas().style.cursor = ''; });
    // les mesures vieillissent : couleurs et âges redessinés chaque minute, la liste relue après REFRESH_MS
    setInterval(() => { this.draw(); this.update(); }, 60e3);
    this.update();
  }

  /** le rayon de la recherche (km) : la moitié de la diagonale de la vue, 60 à 150 par pas de 30 (l'appli : searchKm) */
  radius() {
    const b = this.map.getBounds(), c = this.map.getCenter();
    const km = Math.max(c.distanceTo(b.getNorthEast()), c.distanceTo(b.getSouthWest())) / 1000;
    return Math.min(150, Math.max(60, Math.ceil(km / 30) * 30));
  }

  async update() {
    const m = this.map;
    if (m.getZoom() < StationLayer.MIN_Z) return;
    const c = m.getCenter(), r = this.radius(), a = this.at;
    // pas de nouvelle demande tant que la vue reste dans le cercle déjà lu et que la lecture est fraîche
    if (a && Date.now() - a.t < StationLayer.REFRESH_MS && r <= a.r && c.distanceTo(a.c) / 1000 + r / 2 <= a.r) return;
    const seq = ++this.seq;
    try {
      const res = await mapBusy(fetch(`/api/v1/stations?lat=${c.lat.toFixed(3)}&lon=${c.lng.toFixed(3)}&r=${r}`));
      if (!res.ok || seq !== this.seq) return;
      const list = await mapBusy(res.json());
      if (seq !== this.seq || !Array.isArray(list)) return;
      this.list = list;
      this.at = { t: Date.now(), c, r };
      this.draw();
    } catch { /* réseau coupé : redemandé au prochain déplacement */ }
  }

  /** la classe de couleur de l'appli (windClass) */
  static cls(s, nowS) {
    if (nowS - s.t > StationLayer.STALE_S || typeof s.avg !== 'number') return 'old';
    const max = typeof s.max === 'number' ? s.max : s.avg;
    if (s.avg < 3 && max < 8) return 'calm';
    return s.avg > 25 || max > 35 ? 'red' : s.avg > 15 || max > 25 ? 'orange' : 'green';
  }

  static age(sec) {
    if (sec < StationLayer.FRESH_S) return '';
    const m = Math.round(sec / 60);
    return m < 60 ? m + ' min' : `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}`;
  }

  draw() {
    const nowS = Date.now() / 1000, kmh = v => (typeof v === 'number' ? String(Math.round(v)) : '—');
    const features = this.list.map(s => ({
      type: 'Feature', geometry: { type: 'Point', coordinates: [s.lon, s.lat] },
      properties: {
        ...s, cls: StationLayer.cls(s, nowS), rot: typeof s.dir === 'number' ? s.dir + 180 : 0,
        v: `${kmh(s.avg)}/${kmh(s.max)}`, ageText: StationLayer.age(nowS - s.t),
      },
    }));
    this.map.getSource('stations')?.setData({ type: 'FeatureCollection', features });
  }

  addLayers(before) {
    const m = this.map;
    m.addSource('stations', {
      type: 'geojson', data: { type: 'FeatureCollection', features: [] }, maxzoom: 14,
      attribution: this.fr ? 'Balises : winds.mobi et les réseaux cités sur chaque balise' : 'Weather stations: winds.mobi and the networks named on each station',
    });
    m.addLayer({
      id: 'stations', type: 'symbol', source: 'stations', minzoom: StationLayer.MIN_Z,
      layout: {
        'icon-image': ['concat', 'ws-', ['get', 'cls']], 'icon-size': iconAtZoom(1), 'icon-rotate': ['get', 'rot'], 'icon-rotation-alignment': 'map', 'icon-allow-overlap': false,
        // le vent à tous les zooms ; l'âge de la mesure de près seulement (zoom 13), et à partir de 10 min
        'text-field': ['step', ['zoom'], ['get', 'v'], 13, ['case', ['==', ['get', 'ageText'], ''], ['get', 'v'], ['format', ['get', 'v'], {}, '\n', {}, ['get', 'ageText'], { 'font-scale': 0.8 }]]],
        'text-font': FONT_B, 'text-size': MARK_TEXT, 'text-anchor': 'left', 'text-offset': [1, 0], 'text-optional': true, 'text-justify': 'left',
      },
      paint: { 'text-color': ['match', ['get', 'cls'], 'red', '#9E1018', 'orange', '#7A4500', 'old', '#5E5E5E', '#00602E'], 'text-halo-color': '#FFFFFF', 'text-halo-width': 2.2 },
    }, before && m.getLayer(before) ? before : undefined);
  }

  /** true quand une balise est sous ce point (les autres fiches lui laissent le clic) */
  static under(map, p, r = 8) {
    return map.getLayer('stations') ? map.queryRenderedFeatures([[p.x - r, p.y - r], [p.x + r, p.y + r]], { layers: ['stations'] }) : [];
  }

  click(e) {
    if (this.busy(e.point)) return;
    const f = StationLayer.under(this.map, e.point)[0];
    if (!f) return;
    const P = f.properties, fr = this.fr, nowS = Date.now() / 1000;
    const num = v => (v === null || v === undefined || v === '' || v === 'null' ? null : Number(v));
    const dir = num(P.dir), avg = num(P.avg), max = num(P.max), alt = num(P.alt), t = Number(P.t);
    const CARD = fr ? ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSO', 'SO', 'OSO', 'O', 'ONO', 'NO', 'NNO'] : ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
    const box = document.createElement('div');
    box.className = 'ob-pop';
    const b = document.createElement('strong');
    b.textContent = P.n;
    box.append(b);
    if (P.p) box.append(document.createElement('br'), P.p);
    const wind = [dir !== null ? CARD[Math.round((((dir % 360) + 360) % 360) / 22.5) % 16] : '', avg !== null ? `${Math.round(avg)} km/h` : '',
      max !== null ? (fr ? `rafales ${Math.round(max)} km/h` : `gusts ${Math.round(max)} km/h`) : ''].filter(Boolean).join(' · ');
    if (wind) box.append(document.createElement('br'), wind);
    const when = new Date(t * 1000).toLocaleTimeString(fr ? 'fr-FR' : 'en-GB', { hour: '2-digit', minute: '2-digit' });
    const ago = Math.max(0, Math.round((nowS - t) / 60));
    box.append(document.createElement('br'), (fr ? `Mesure de ${when} (il y a ${ago} min)` : `Reading at ${when} (${ago} min ago)`) + (alt !== null ? ` · ${Math.round(alt)} m` : ''));
    new maplibregl.Popup({ closeButton: false, maxWidth: '260px' }).setLngLat(f.geometry.coordinates).setDOMContent(box).addTo(this.map);
  }
}
