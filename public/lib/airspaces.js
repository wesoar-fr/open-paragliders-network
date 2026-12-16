// Les espaces aériens sur les cartes du serveur (carte publique, lien de suivi) : les zones d'openAIP que le serveur lit
// pour elles (GET /api/v1/airspaces?bbox=), à partir du zoom MIN_Z. Dessinées comme dans l'appli WS Nav (src/map/layers.ts,
// src/nav/airspace/categories.ts : changer les deux ensemble) : la couleur de leur catégorie (classe A à G, CTR, R, P,
// dangereuse, parcs, secteurs vol libre…), un fond léger, une bande à l'intérieur du bord, le bord net sur un liseré blanc,
// en tirets pour les TMZ, RMZ, secteurs vol libre et les zones pas actives en ce moment ; plus marquées quand elles
// partent du sol (l'appli marque celles à l'altitude du pilote) ; leur nom et leurs limites (▼ plancher – ▲ plafond) le
// long du bord à partir du zoom LABEL_Z. Sous les obstacles, les pilotes et leurs traces. Un clic sur la carte (ni sur un pilote ni sur un obstacle) donne les zones de cet endroit et leurs
// limites, en texte (jamais en HTML). Données © openAIP (CC BY-NC 4.0).

/** les catégories de l'appli et leur couleur (categories.ts CATEGORIES) */
const CAT_COLOR = {
  A: '#A61E4D', B: '#C2255C', C: '#D6336C', D: '#2F6FED', E: '#4DABF7', F: '#91A7FF', G: '#ADB5BD', ATZ: '#F06595',
  TMZ: '#495057', RMZ: '#6C757D', R: '#C8102E', P: '#7A0010', PARK: '#5C940D', Q: '#E8590C', GSEC: '#2B8A3E', ASRA: '#7048E8', OTHER: '#868E96',
};
/** le type d'une zone comme l'appli le lit (openair.ts) : les noms longs d'openAIP ramenés aux siens ; en OpenAIR classique
 *  (sans AY) le type est dans la classe (« AC R », « AC CTR ») ou dans le nom */
const AY_ALIAS = { RESTRICTED: 'R', DANGER: 'Q', PROHIBITED: 'P', GP: 'P', OFR: 'PARK', TFR: 'R', ALERT: 'Q', WARNING: 'Q', MTA: 'ASRA',
  ATZ: 'CTR', MATZ: 'CTR', HTZ: 'CTR', TIZ: 'RMZ', TIA: 'RMZ', LTA: '', FIS: '', NONE: '', PROTECT: 'PARK' };
const AC_TYPE = { R: 'R', RESTRICTED: 'R', Q: 'Q', DANGER: 'Q', P: 'P', PROHIBITED: 'P', GP: 'P', ZSM: 'PARK',
  CTR: 'CTR', TMA: 'TMA', CTA: 'CTA', TMZ: 'TMZ', RMZ: 'RMZ', W: 'W', GSEC: 'GSEC', TSA: 'TSA', TRA: 'TRA' };
function categoryOf(cls, rawType, name) {
  cls = String(cls ?? '').toUpperCase();
  const type = rawType ? (AY_ALIAS[rawType] ?? rawType)
    : AC_TYPE[cls] ?? (/^[A-D]$/.test(cls) ? /\b(CTR|TMA|CTA|FIR|UIR)\b/.exec(String(name ?? '').toUpperCase())?.[1] ?? '' : '');
  if (type === 'TMZ' || type === 'RMZ' || type === 'R' || type === 'P' || type === 'PARK') return type;
  if (type === 'Q' || type === 'D') return 'Q';
  if (type === 'GSEC' || type === 'W' || cls === 'W') return 'GSEC';
  if (type === 'ASRA' || type === 'TSA' || type === 'TRA') return 'ASRA';
  if (/^(FIR|UIR)$/.test(type)) return 'OTHER';
  if (/^[A-G]$/.test(cls)) return type === 'CTR' && (cls === 'F' || cls === 'G') ? 'ATZ' : cls;
  return /^(CTR|TMA|CTA)$/.test(type) ? 'D' : 'OTHER';
}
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
  static LABEL_Z = 9;
  static LAYERS = ['asp-fill', 'asp-band', 'asp-casing', 'asp-line', 'asp-line-dash', 'asp-label'];
  /** la vue demandée : bornée autour du centre (une vue 3D inclinée va jusqu'à l'horizon), arrondie aux degrés entiers ;
   *  le serveur ne sert pas plus de 8° de côté */
  static HALF_LAT = 3;
  static HALF_LON = 3.4;
  /** zones gardées sur la carte : au-delà, elle repart de celles de la vue */
  static KEEP = 4000;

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
    /** les zones déjà données à la carte : une nouvelle vue n'y ajoute que les siennes */
    this.feed = sourceFeed(map, 'airspaces');
    this.seen = new Set();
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
      const r = await mapBusy(fetch('/api/v1/airspaces?bbox=' + b.join(',')));
      if (!r.ok || seq !== this.seq) return;
      const fc = await mapBusy(r.json());
      if (seq !== this.seq) return;
      this.have = b;
      if (this.seen.size > AirspaceLayer.KEEP) { this.seen.clear(); this.feed.clear(); }
      this.feed.add(AirspaceLayer.dress(fc, this.seen));
    } catch { /* réseau coupé : redemandé au prochain déplacement */ }
  }

  /** à chaque zone ce que l'appli dessine : sa couleur, tirets, pas active en ce moment, partie du sol, son texte ;
   *  les grandes d'abord, les petites dessinées dessus (`o`, l'ordre des couches). `seen` : les zones déjà sur la carte,
   *  laissées de côté ; les nouvelles y entrent */
  static dress(fc, seen) {
    const now = Date.now() / 1000;
    const feats = [];
    for (const f of fc?.features ?? []) {
      if (!f?.geometry || !f.properties) continue;
      const P = f.properties, c = f.geometry.coordinates?.[0] ?? [], key = [P.name, P.cls, P.type, P.lower, P.upper, P.act, P.notam, c.length, c[0], c[c.length >> 1]].join('|');
      if (seen.has(key)) continue;
      seen.add(key);
      f.id = seen.size;
      feats.push(f);
    }
    const area = f => { const c = f.geometry.coordinates?.[0] ?? []; let w = 180, e = -180, s = 90, n = -90; for (const [x, y] of c) { w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y); } return (e - w) * (n - s); };
    for (const f of feats) {
      const P = f.properties, cat = categoryOf(P.cls, P.type, P.name);
      P.o = -area(f);
      const windows = String(P.act ?? '').split(',').filter(Boolean).map(x => x.split('/').map(Number));
      const off = P.notam === true || (windows.length > 0 && !windows.some(([a, b]) => a <= now && now < b));
      P.color = CAT_COLOR[cat] ?? CAT_COLOR.OTHER;
      P.dashed = cat === 'TMZ' || cat === 'RMZ' || cat === 'GSEC' || off;
      P.ign = off;
      P.low = P.lowerRef === 'GND' || P.lowerRef === 'AGL' || (P.lowerM !== null && P.lowerM !== undefined && Number(P.lowerM) <= 0);
      P.label = `${P.name}  ▼ ${limit(P.lower, P.lowerM, P.lowerRef)} – ▲ ${limit(P.upper, P.upperM, P.upperRef)}${P.notam === true ? (fr ? '  (activation par NOTAM)' : '  (activated by NOTAM)') : off ? (fr ? '  (inactive)' : '  (inactive)') : ''}`;
    }
    return feats.sort((a, b) => a.properties.o - b.properties.o);
  }

  addLayers(before) {
    const m = this.map;
    m.addSource('airspaces', {
      type: 'geojson', data: { type: 'FeatureCollection', features: [] }, tolerance: 0.3, maxzoom: 13,
      attribution: fr ? 'Espaces aériens © <a href="https://www.openaip.net">openAIP</a> (CC BY-NC 4.0)' : 'Airspaces © <a href="https://www.openaip.net">openAIP</a> (CC BY-NC 4.0)',
    });
    const at = before && m.getLayer(before) ? before : undefined;
    const z = AirspaceLayer.MIN_Z, add = l => m.addLayer({ source: 'airspaces', minzoom: z, ...l }, at);
    const is = p => ['==', ['get', p], true];
    const ign = is('ign'), low = is('low'), color = ['get', 'color'];
    // pâle dézoomé : 40 % au zoom 9, entier au zoom de vol (le bord et le texte non)
    const fade = v => ['interpolate', ['linear'], ['zoom'], 9, ['*', 0.4, v], FLY_ZOOM, v];
    const order = { 'line-sort-key': ['get', 'o'] };
    add({ id: 'asp-fill', type: 'fill', layout: { 'fill-sort-key': ['get', 'o'] }, paint: { 'fill-color': color, 'fill-opacity': fade(['case', ign, 0.015, low, 0.08, 0.03]) } });
    // la bande à l'intérieur du bord : on voit d'un coup d'œil de quel côté est la zone
    add({ id: 'asp-band', type: 'line', layout: { 'line-join': 'round', ...order }, paint: { 'line-color': color,
      'line-width': ['interpolate', ['linear'], ['zoom'], 7, 3, 10, 8, 13, 16], 'line-offset': ['interpolate', ['linear'], ['zoom'], 7, 1.5, 10, 4, 13, 8],
      'line-opacity': fade(['case', ign, 0.05, low, 0.32, 0.13]) } });
    const width = ['case', low, 2, 1.3], opacity = ['case', ign, 0.35, low, 1, 0.6];
    // le liseré blanc sous le bord : là où deux zones se touchent, la ligne qui les sépare reste lisible
    add({ id: 'asp-casing', type: 'line', layout: { 'line-join': 'round', ...order }, paint: { 'line-color': '#FFFFFF', 'line-width': ['+', width, 2.5], 'line-opacity': ['*', opacity, 0.85] } });
    add({ id: 'asp-line', type: 'line', filter: ['!', is('dashed')], layout: order, paint: { 'line-color': color, 'line-width': width, 'line-opacity': opacity } });
    add({ id: 'asp-line-dash', type: 'line', filter: is('dashed'), layout: order, paint: { 'line-color': color, 'line-width': width, 'line-opacity': opacity, 'line-dasharray': [3, 2] } });
    add({
      id: 'asp-label', type: 'symbol', minzoom: AirspaceLayer.LABEL_Z,
      layout: { 'symbol-placement': 'line', 'symbol-spacing': 420, 'text-field': ['get', 'label'], 'text-font': FONT_B, 'text-size': MARK_TEXT, 'text-offset': [0, 1.2], 'text-max-angle': 30 },
      paint: { 'text-color': color, 'text-halo-color': '#FFFFFF', 'text-halo-width': 2, 'text-opacity': ['case', ign, 0.45, low, 1, 0.75] },
    });
  }

  // ── fiche au clic ──────────────────────────────────────────────────────────────────────────────────────────────

  click(e) {
    const m = this.map, p = e.point, r = 6;
    if (m.getZoom() < AirspaceLayer.MIN_Z || this.busy(p)) return;
    // un décollage, un atterrissage ou une balise sous le doigt a sa propre fiche (sites.js, stations.js)
    if (typeof SiteLayer === 'function' && SiteLayer.under(m, p).length) return;
    if (typeof StationLayer === 'function' && StationLayer.under(m, p).length) return;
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
      b.style.color = z.color;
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
