// Les espaces aériens sur les cartes du serveur (carte publique, lien de suivi) : les zones d'openAIP que le serveur lit
// pour elles (GET /api/v1/airspaces?bbox=), à partir du zoom MIN_Z. Un contour fin et un fond léger selon la zone :
// rouge pour les zones réglementées, dangereuses et interdites, bleu pour celles des aérodromes et du contrôle (CTR, TMA,
// CTA), gris pour les autres ; leur nom le long du contour à partir du zoom LABEL_Z. Sous les obstacles, les pilotes et
// leurs traces. Un clic sur la carte (ni sur un pilote ni sur un obstacle) donne les zones de cet endroit et leurs
// limites, en texte (jamais en HTML). Données © openAIP (CC BY-NC 4.0).

const COLOR = { r: '#D0202E', c: '#1F5FD6', o: '#6B7280' };
const fr = /^fr/i.test(navigator.language);
const T = fr
  ? { cls: 'Classe {c}', gnd: 'Sol', unl: 'Illimité', agl: 'sol', notam: 'Activée par NOTAM', act: 'Active {a} → {b}', none: 'Aucun espace aérien ici', more: '… et {n} autres',
    types: { R: 'Zone réglementée', P: 'Zone interdite', Q: 'Zone dangereuse', D: 'Zone dangereuse', GSEC: 'Secteur vol à voile', OFR: 'Restriction de survol', TFR: 'Restriction temporaire', TSA: 'Zone militaire temporaire', TRA: 'Zone militaire temporaire', ASRA: 'Zone militaire', MTA: 'Zone militaire' } }
  : { cls: 'Class {c}', gnd: 'Ground', unl: 'Unlimited', agl: 'AGL', notam: 'Activated by NOTAM', act: 'Active {a} → {b}', none: 'No airspace here', more: '… and {n} more',
    types: { R: 'Restricted area', P: 'Prohibited area', Q: 'Danger area', D: 'Danger area', GSEC: 'Gliding sector', OFR: 'Overflight restriction', TFR: 'Temporary restriction', TSA: 'Temporary segregated area', TRA: 'Temporary reserved area', ASRA: 'Military area', MTA: 'Military training area' } };
/** zones listées au plus dans la fiche d'un clic */
const LIST_MAX = 12;

export class AirspaceLayer {
  /** zoom à partir duquel les zones sont demandées et dessinées, puis leurs noms */
  static MIN_Z = 8;
  static LABEL_Z = 10;
  static LAYERS = ['asp-fill', 'asp-line', 'asp-label'];
  /** la vue demandée : bornée autour du centre (une vue 3D inclinée va jusqu'à l'horizon), arrondie aux degrés entiers ;
   *  le serveur ne sert pas plus de 8° de côté */
  static HALF_LAT = 3;
  static HALF_LON = 3.4;

  /**
   * @param map    la carte MapLibre, déjà chargée
   * @param opt.before  la couche sous laquelle les poser
   * @param opt.busy    (point) => true quand un clic à cet endroit est pour autre chose (un pilote)
   */
  constructor(map, opt = {}) {
    this.map = map;
    this.busy = opt.busy ?? (() => false);
    this.have = null;
    this.seq = 0;
    this.popup = null;
    this.addLayers(opt.before);
    map.on('moveend', () => this.update());
    map.on('click', e => this.click(e));
    this.update();
  }

  /** la vue à demander [ouest, sud, est, nord], en degrés entiers ; null sous MIN_Z */
  wanted() {
    const m = this.map;
    if (m.getZoom() < AirspaceLayer.MIN_Z) return null;
    const b = m.getBounds(), c = m.getCenter(), H = AirspaceLayer.HALF_LAT, L = AirspaceLayer.HALF_LON;
    const w = Math.floor(Math.max(b.getWest(), c.lng - L, -180)), e = Math.ceil(Math.min(b.getEast(), c.lng + L, 180));
    const s = Math.floor(Math.max(b.getSouth(), c.lat - H, -85)), n = Math.ceil(Math.min(b.getNorth(), c.lat + H, 85));
    return e > w && n > s ? [w, s, e, n] : null;
  }

  async update() {
    const b = this.wanted(), h = this.have;
    // déjà là : la vue est dans ce qui a été lu
    if (!b || (h && b[0] >= h[0] && b[1] >= h[1] && b[2] <= h[2] && b[3] <= h[3])) return;
    const seq = ++this.seq;
    try {
      const r = await fetch('/api/v1/airspaces?bbox=' + b.join(','));
      if (!r.ok || seq !== this.seq) return;
      const fc = await r.json();
      if (seq !== this.seq) return;
      this.have = b;
      this.map.getSource('airspaces')?.setData(fc);
    } catch { /* réseau coupé : redemandé au prochain déplacement */ }
  }

  addLayers(before) {
    const m = this.map;
    m.addSource('airspaces', {
      type: 'geojson', data: { type: 'FeatureCollection', features: [] }, tolerance: 0.3,
      attribution: fr ? 'Espaces aériens © <a href="https://www.openaip.net">openAIP</a> (CC BY-NC 4.0)' : 'Airspaces © <a href="https://www.openaip.net">openAIP</a> (CC BY-NC 4.0)',
    });
    const color = ['match', ['get', 'kind'], 'r', COLOR.r, 'c', COLOR.c, COLOR.o];
    const at = before && m.getLayer(before) ? before : undefined;
    const z = AirspaceLayer.MIN_Z;
    m.addLayer({ id: 'asp-fill', type: 'fill', source: 'airspaces', minzoom: z, paint: { 'fill-color': color, 'fill-opacity': ['match', ['get', 'kind'], 'o', 0.05, 0.08] } }, at);
    m.addLayer({ id: 'asp-line', type: 'line', source: 'airspaces', minzoom: z, layout: { 'line-join': 'round' },
      paint: { 'line-color': color, 'line-opacity': 0.85, 'line-width': ['interpolate', ['linear'], ['zoom'], z, 0.8, 13, 1.6] } }, at);
    m.addLayer({
      id: 'asp-label', type: 'symbol', source: 'airspaces', minzoom: AirspaceLayer.LABEL_Z,
      layout: { 'symbol-placement': 'line', 'symbol-spacing': 400, 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Regular'], 'text-size': 10.5, 'text-offset': [0, 0.7], 'text-max-angle': 30 },
      paint: { 'text-color': color, 'text-halo-color': 'rgba(255,255,255,0.9)', 'text-halo-width': 1.3 },
    }, at);
  }

  // ── fiche au clic ──────────────────────────────────────────────────────────────────────────────────────────────

  click(e) {
    const m = this.map, p = e.point, r = 6;
    if (m.getZoom() < AirspaceLayer.MIN_Z || this.busy(p)) return;
    // un obstacle sous le doigt a sa propre fiche (obstacles.js)
    const ob = typeof ObstacleLayer === 'function' ? ObstacleLayer.LAYERS.filter(id => m.getLayer(id)) : [];
    if (ob.length && m.queryRenderedFeatures([[p.x - r, p.y - r], [p.x + r, p.y + r]], { layers: ob }).length) return;
    const seen = new Set(), zones = [];
    for (const f of m.queryRenderedFeatures(p, { layers: ['asp-fill'] })) {
      const P = f.properties, key = [P.name, P.lower, P.upper].join('|');
      if (seen.has(key)) continue;
      seen.add(key);
      zones.push(P);
    }
    this.popup?.remove();
    if (!zones.length) return;
    zones.sort((a, b) => (Number(a.lowerM) || 0) - (Number(b.lowerM) || 0));
    const box = document.createElement('div');
    box.className = 'asp-pop';
    for (const z of zones.slice(0, LIST_MAX)) {
      const d = document.createElement('div');
      const b = document.createElement('strong');
      b.textContent = z.name;
      b.style.color = COLOR[z.kind] ?? COLOR.o;
      const what = [T.types[z.type] ?? z.type, /^[A-G]$/.test(z.cls) ? T.cls.replace('{c}', z.cls) : ''].filter(Boolean).join(' · ');
      d.append(b);
      if (what) d.append(document.createElement('br'), what);
      d.append(document.createElement('br'), `${limit(z.lower, z.lowerM, z.lowerRef)} – ${limit(z.upper, z.upperM, z.upperRef)}`);
      const act = activation(z);
      if (act) d.append(document.createElement('br'), act);
      box.append(d);
    }
    if (zones.length > LIST_MAX) box.append(Object.assign(document.createElement('div'), { textContent: T.more.replace('{n}', zones.length - LIST_MAX) }));
    this.popup = new maplibregl.Popup({ closeButton: true, maxWidth: '280px' }).setLngLat(e.lngLat).setDOMContent(box).addTo(m);
  }
}

/** une limite telle qu'écrite, et en mètres quand elle est en pieds ou en niveau de vol */
function limit(text, m, ref) {
  if (ref === 'GND') return T.gnd;
  if (ref === 'UNL') return T.unl;
  const t = String(text ?? '').replace(/ AGL$/, ' ' + T.agl);
  const v = Number(m);
  if (m === null || m === undefined || m === '' || !Number.isFinite(v) || / m /.test(text + ' ')) return t;
  return `${t} (${ref === 'STD' ? '≈ ' : ''}${Math.round(v).toLocaleString(fr ? 'fr-FR' : 'en-GB')} m)`;
}

/** ses fenêtres d'activation à venir ou en cours, à l'heure du navigateur */
function activation(z) {
  if (z.notam === true || z.notam === 'true') return T.notam;
  const now = Date.now() / 1000;
  const when = t => new Date(t * 1000).toLocaleString(fr ? 'fr-FR' : 'en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const w = String(z.act ?? '').split(',').map(x => x.split('/').map(Number)).filter(([a, b]) => b > now).slice(0, 2);
  return w.map(([a, b]) => T.act.replace('{a}', when(a)).replace('{b}', when(b))).join(' ; ');
}
