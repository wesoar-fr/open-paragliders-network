// Les espaces aériens sur les cartes du serveur (carte publique, lien de suivi) : les zones d'openAIP que le serveur lit
// pour elles (GET /api/v1/airspaces?bbox=), à partir du zoom MIN_Z. Dessinées comme dans l'appli WS Nav (src/map/layers.ts,
// src/nav/airspace/categories.ts : changer les deux ensemble) : la couleur de leur catégorie (classe A à G, CTR, R, P,
// dangereuse, parcs, secteurs vol libre…), un fond léger, une bande à l'intérieur du bord, le bord net sur un liseré blanc,
// en tirets pour les TMZ, RMZ, secteurs vol libre et les zones pas actives en ce moment ; plus marquées quand elles
// partent du sol (l'appli marque celles à l'altitude du pilote) ; leur nom et leurs limites (▼ plancher – ▲ plafond) le
// long du bord à partir du zoom LABEL_Z. Sous les obstacles, les pilotes et leurs traces. Un clic sur la carte (ni sur un pilote ni sur un obstacle) donne les zones de cet endroit et leurs
// limites, en texte (jamais en HTML). Données © openAIP (CC BY-NC 4.0).
// Les NOTAM (GET /api/v1/notams, à partir du zoom NOTAM_Z) : leurs zones dessinées comme les autres (rouge, orange), et
// les zones « activées par NOTAM » d'openAIP actives seulement pendant leurs NOTAM ; aucun reçu : grisées, « activation non
// confirmée » (comme l'appli depuis le 26/12/2026). Le texte du NOTAM, sa source et son heure dans la fiche du clic.
// NOTAM : SOFIA-Briefing, DGAC / SIA (Licence Ouverte 2.0). Ce qui manque ou n'est pas montré : airnotice.js.

import { AirNotice } from '/lib/airnotice.js';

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
    notamOld: 'Activée par NOTAM : la dernière réponse a plus de 6 h', unconf: 'Activation non confirmée : aucun NOTAM d’activation reçu', tagUnconf: 'activation non confirmée', zsm: 'ZSM SpotAiR – FFVL', byNotam: 'Activée par NOTAM {n}', src: 'NOTAM SIA (SOFIA-Briefing), reçus le {t}', circle: 'Cercle approché (forme absente du NOTAM)',
    types: { PARK: 'Zone protégée', R: 'Zone réglementée', P: 'Zone interdite', Q: 'Zone dangereuse', D: 'Zone dangereuse', GSEC: 'Secteur vol à voile', OFR: 'Restriction de survol', TFR: 'Restriction temporaire', TSA: 'Zone militaire temporaire', TRA: 'Zone militaire temporaire', ASRA: 'Zone militaire', MTA: 'Zone militaire' } }
  : { cls: 'Class {c}', gnd: 'Ground', unl: 'Unlimited', agl: 'AGL', notam: 'Activated by NOTAM', act: 'Active {a} → {b}', none: 'No airspace here', more: '… and {n} more',
    notamOld: 'Activated by NOTAM: the last answer is over 6 h old', unconf: 'Activation not confirmed: no activation NOTAM received', tagUnconf: 'activation not confirmed', zsm: 'ZSM SpotAiR – FFVL', byNotam: 'Activated by NOTAM {n}', src: 'NOTAM SIA (SOFIA-Briefing), received {t}', circle: 'Approximate circle (no shape in the NOTAM)',
    types: { PARK: 'Protected area', R: 'Restricted area', P: 'Prohibited area', Q: 'Danger area', D: 'Danger area', GSEC: 'Gliding sector', OFR: 'Overflight restriction', TFR: 'Temporary restriction', TSA: 'Temporary segregated area', TRA: 'Temporary reserved area', ASRA: 'Military area', MTA: 'Military training area' } };
/** zones listées au plus dans la fiche d'un clic */
const LIST_MAX = 12;
/** une réponse plus vieille ne dit plus si une zone « par NOTAM » est active (l'appli : NOTAM_TRUST_MS) */
const NOTAM_TRUST_S = 6 * 3600;
/** les ids des zones de NOTAM sur la carte (les zones d'openAIP ont les petits) */
const NOTAM_ID0 = 1e7;

export class AirspaceLayer {
  /** zoom à partir duquel les zones sont demandées et dessinées, puis leurs noms */
  static MIN_Z = 8;
  static LABEL_Z = 9;
  static LAYERS = ['asp-fill', 'asp-band', 'asp-casing', 'asp-line', 'asp-line-dash', 'asp-label'];
  /** zoom à partir duquel les NOTAM sont demandés (le serveur sert 3 × 2 cases de 2° au plus) */
  static NOTAM_Z = 8.5;
  /** NOTAM redemandés après (s) ; plus tôt quand le serveur attendait encore SOFIA */
  static NOTAM_EVERY = 600;
  static NOTAM_RETRY = 15;
  /** ce qui n'est pas arrivé (un pays, une case de NOTAM, le réseau) redemandé après (s) */
  static RETRY = 60;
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
   * @param opt.notams  le serveur sert les NOTAM (GET /api/v1 : notams)
   */
  constructor(map, opt = {}) {
    this.map = map;
    this.notamsOn = opt.notams === true;
    /** les zones d'openAIP données à la carte, par leur clé k ; ce que les NOTAM leur changent ; les ids des zones de NOTAM */
    this.byK = new Map();
    this.changes = new Map();
    this.notamIds = [];
    this.notamAsked = { key: '', at: 0, wait: 0, box: null, loading: false };
    this.notamSeq = 0;
    /** les dernières réponses, pour la pastille (airnotice.js) */
    this.notams = null;
    this.notamError = false;
    this.notamFeats = [];
    this.air = { isos: null, zsm: null, error: false, bad: false, loading: false, at: 0 };
    this.notice = new AirNotice();
    map.addControl(this.notice, 'top-left');
    this.busy = opt.busy ?? (() => false);
    this.have = null;
    this.seq = 0;
    this.popup = null;
    this.addLayers(opt.before);
    /** les zones déjà données à la carte : une nouvelle vue n'y ajoute que les siennes */
    this.feed = sourceFeed(map, 'airspaces');
    this.seen = new Set();
    map.on('moveend', () => { this.update(); this.updateNotams(); this.tell(); });
    map.on('click', e => this.click(e));
    this.update();
    this.tell();
    setInterval(() => { this.update(); this.updateNotams(); this.relook(); this.tell(); }, AirspaceLayer.NOTAM_RETRY * 1000);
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
    const b = this.wanted(), h = this.have, A = this.air, now = Date.now() / 1000;
    // déjà là : la vue est dans ce qui a été lu ; ce qui a manqué est redemandé
    if (!b || (h && b[0] >= h[0] && b[1] >= h[1] && b[2] <= h[2] && b[3] <= h[3] && !(A.bad && now - A.at >= AirspaceLayer.RETRY))) return;
    const seq = ++this.seq;
    A.loading = true; A.at = now;
    this.tell();
    try {
      const r = await mapBusy(fetch('/api/v1/airspaces?bbox=' + b.join(',')));
      if (seq !== this.seq) return;
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const fc = await mapBusy(r.json());
      if (seq !== this.seq) return;
      this.have = b;
      A.isos = fc.countries ?? null; A.zsm = fc.zsm ?? null; A.error = false; A.loading = false;
      A.bad = (A.isos ?? []).some(c => c.state === 'failed');
      if (this.seen.size > AirspaceLayer.KEEP) { this.seen.clear(); this.feed.clear(); this.byK.clear(); this.notamIds = []; this.notamFeats = []; this.notamAsked.key = ''; }
      const feats = AirspaceLayer.dress(fc, this.seen, this.changes);
      for (const f of feats) if (f.properties.k) this.byK.set(f.properties.k, f);
      this.feed.add(feats);
      this.updateNotams();
    } catch { if (seq === this.seq) { A.error = A.bad = true; A.loading = false; } /* redemandé après RETRY s */ }
    this.tell();
  }

  /** les cases de 2° des NOTAM à demander [ouest, sud, est, nord] : celles de la vue, 3 de large et 2 de haut au plus
   *  autour du centre ; null sous NOTAM_Z */
  notamBox() {
    const m = this.map;
    if (!this.notamsOn || m.getZoom() < AirspaceLayer.NOTAM_Z) return null;
    const b = m.getBounds(), c = m.getCenter(), G = 2;
    const cx = Math.floor(c.lng / G), cy = Math.floor(c.lat / G);
    let w = Math.floor(Math.max(b.getWest(), -180) / G), e = Math.ceil(Math.min(b.getEast(), 180) / G) - 1;
    let s = Math.floor(Math.max(b.getSouth(), -84) / G), n = Math.ceil(Math.min(b.getNorth(), 84) / G) - 1;
    w = Math.max(w, cx - 1); e = Math.min(e, cx + 1);
    // deux rangées : celle du centre et la plus proche de lui
    if (n - s > 1) { const up = c.lat / G - cy >= 0.5; s = up ? cy : cy - 1; n = s + 1; }
    return [w * G, s * G, (e + 1) * G, (n + 1) * G];
  }

  /** redemande les NOTAM de la vue quand elle a changé de cases, qu'ils ont NOTAM_EVERY s, ou que le serveur attendait SOFIA */
  async updateNotams() {
    const b = this.notamBox();
    if (!b) return;
    const key = b.join(','), a = this.notamAsked, now = Date.now() / 1000;
    if (key === a.key && (a.loading || now - a.at < a.wait)) return;
    // une autre vue : ce que disait la réponse d'avant n'est pas pour elle
    if (key !== a.key) { this.notams = null; this.notamError = false; }
    const seq = ++this.notamSeq, ask = this.notamAsked = { key, at: now, wait: AirspaceLayer.RETRY, box: b, loading: true };
    this.tell();
    try {
      const r = await mapBusy(fetch('/api/v1/notams?bbox=' + key));
      if (seq !== this.notamSeq) return;
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await mapBusy(r.json());
      if (seq !== this.notamSeq) return;
      ask.wait = j.pending === true ? AirspaceLayer.NOTAM_RETRY : j.missing?.length ? AirspaceLayer.RETRY : AirspaceLayer.NOTAM_EVERY;
      this.notamError = false;
      this.notams = j;
      this.applyNotams(j);
    } catch { if (seq === this.notamSeq) this.notamError = true; /* redemandé après RETRY s */ }
    ask.loading = false;
    this.tell();
  }

  /** les fenêtres d'activation commencent et finissent pendant que la page est ouverte : les zones concernées redessinées */
  relook() {
    const src = this.map.getSource('airspaces');
    if (!src) return;
    const now = Date.now() / 1000, add = [], sig = P => [P.ign, P.hide, P.label].join('|');
    const look = (f, ch) => {
      const P = f.properties;
      if (!P.act && !P.watch) return;
      const was = sig(P);
      AirspaceLayer.look(P, now, ch);
      if (sig(P) !== was) add.push(f);
    };
    for (const [k, f] of this.byK) look(f, this.changes.get(k));
    for (const f of this.notamFeats) look(f);
    if (add.length) void src.updateData({ add });
  }

  /** l'état des données de la vue, pour la pastille */
  tell() {
    const m = this.map, b = m.getBounds(), view = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()], A = this.air, j = this.notams;
    const seen = f => { const x = f.bb ??= boxOf(f); return x[0] <= view[2] && x[2] >= view[0] && x[1] <= view[3] && x[3] >= view[1]; };
    const near = m.getZoom() >= AirspaceLayer.NOTAM_Z, inAir = m.getZoom() >= AirspaceLayer.MIN_Z;
    // les NOTAM sans tracé dont le cercle Q) touche la vue
    const kx = 111195 * Math.cos(((view[1] + view[3]) / 2) * Math.PI / 180);
    const texts = (j?.texts ?? []).filter(({ at }) => !at || Math.hypot(Math.max(view[0] - at[0], 0, at[0] - view[2]) * kx, Math.max(view[1] - at[1], 0, at[1] - view[3]) * 111195) <= at[2]);
    let unconfirmed = 0;
    if (near) for (const k of this.changes.keys()) { const f = this.byK.get(k); if (f?.properties.unconf && seen(f)) unconfirmed++; }
    this.notice.set({
      now: Date.now() / 1000, view,
      air: { zoom: inAir, some: !inAir || [...this.byK.values()].some(seen), loading: A.loading, error: A.error, isos: A.isos, zsm: A.zsm },
      notam: {
        off: !this.notamsOn, zoom: near, loading: this.notamAsked.loading || j?.pending === true, error: this.notamError && !j, box: this.notamAsked.box,
        at: j?.cells?.length ? Math.min(...j.cells.map(c => c.at)) : 0, missing: j?.missing ?? [], bad: j?.bad ?? 0,
        drawn: new Set(this.notamFeats.filter(seen).map(f => f.properties.name)).size, unconfirmed, texts, more: (j?.textCount ?? 0) - (j?.texts?.length ?? 0),
      },
    });
  }

  /** les zones de NOTAM remplacent les précédentes ; les zones d'openAIP changées (ou rendues) sont redessinées */
  applyNotams(j) {
    const src = this.map.getSource('airspaces');
    if (!src) return;
    const changes = new Map(Object.entries(j.zones ?? {}));
    const touched = new Set([...this.changes.keys(), ...changes.keys()]);
    this.changes = changes;
    const add = [];
    for (const k of touched) {
      const f = this.byK.get(k);
      if (!f) continue;
      AirspaceLayer.look(f.properties, Date.now() / 1000, changes.get(k));
      add.push(f);
    }
    const notams = [];
    for (const f of j.features ?? []) {
      if (!f?.geometry || !f.properties) continue;
      f.id = NOTAM_ID0 + notams.length;
      f.properties.o = -bboxArea(f) - 1e-9;
      AirspaceLayer.look(f.properties, Date.now() / 1000);
      notams.push(f);
    }
    this.notamFeats = notams;
    const remove = this.notamIds.filter(id => id >= NOTAM_ID0 + notams.length);
    this.notamIds = notams.map(f => f.id);
    void src.updateData({ remove, add: [...add, ...notams] });
  }

  /** à chaque zone ce que l'appli dessine : sa couleur, tirets, pas active en ce moment, partie du sol, son texte ;
   *  les grandes d'abord, les petites dessinées dessus (`o`, l'ordre des couches). `seen` : les zones déjà sur la carte,
   *  laissées de côté ; les nouvelles y entrent */
  static dress(fc, seen, changes = new Map()) {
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
    for (const f of feats) {
      f.properties.o = -bboxArea(f);
      AirspaceLayer.look(f.properties, now, f.properties.k ? changes.get(f.properties.k) : undefined);
    }
    return feats.sort((a, b) => a.properties.o - b.properties.o);
  }

  /** ce que l'appli dessine d'une zone (couleur, tirets, pas active, partie du sol, cachée, texte) ; `ch` : ce que les
   *  NOTAM lui changent (GET /api/v1/notams : fenêtres, surveillée, numéros, heure de la réponse) */
  static look(P, now, ch) {
    if (P.act0 === undefined) { P.act0 = P.act ?? ''; P.notam0 = P.notam; }
    P.act = ch ? ch.act : P.act0;
    P.notam = ch ? false : P.notam0;
    P.watch = !!ch?.watch;
    P.nIds = ch?.notams ?? '';
    if (ch) P.nAt = ch.at;
    const cat = categoryOf(P.cls, P.type, P.name);
    const windows = String(P.act ?? '').split(',').filter(Boolean).map(x => x.split('/').map(Number));
    const on = windows.some(([a, b]) => a <= now && now < b);
    // surveillée sans NOTAM en cours : en tirets comme « par NOTAM » si la réponse est vieille ; sinon, aucun NOTAM reçu :
    // « activation non confirmée » ; ses NOTAM tous finis : cachée
    const old = P.watch && !on && now - Number(P.nAt || 0) >= NOTAM_TRUST_S;
    P.unconf = P.watch && !old && !windows.length;
    const off = P.notam === true || old || (windows.length > 0 && !on) || (P.watch && !on);
    P.hide = P.watch && !old && windows.length > 0 && !windows.some(([, b]) => b > now);
    P.color = CAT_COLOR[cat] ?? CAT_COLOR.OTHER;
    P.dashed = cat === 'TMZ' || cat === 'RMZ' || cat === 'GSEC' || off;
    P.ign = off;
    P.low = P.lowerRef === 'GND' || P.lowerRef === 'AGL' || (P.lowerM !== null && P.lowerM !== undefined && Number(P.lowerM) <= 0);
    const tag = P.notam === true || old ? (fr ? '  (activation par NOTAM)' : '  (activated by NOTAM)') : P.unconf ? `  (${T.tagUnconf})` : P.nt ? '  NOTAM' : off ? (fr ? '  (inactive)' : '  (inactive)') : '';
    P.label = `${P.nt ? 'NOTAM ' : ''}${P.name}  ▼ ${limit(P.lower, P.lowerM, P.lowerRef)} – ▲ ${limit(P.upper, P.upperM, P.upperRef)}${P.nt ? '' : tag}`;
  }

  addLayers(before) {
    const m = this.map;
    m.addSource('airspaces', {
      type: 'geojson', data: { type: 'FeatureCollection', features: [] }, tolerance: 0.3, maxzoom: 13,
      attribution: (fr ? 'Espaces aériens © <a href="https://www.openaip.net">openAIP</a> (CC BY-NC 4.0)' : 'Airspaces © <a href="https://www.openaip.net">openAIP</a> (CC BY-NC 4.0)')
        + (this.notamsOn ? ' · NOTAM <a href="https://sofia-briefing.aviation-civile.gouv.fr">SIA</a>' : ''),
    });
    const at = before && m.getLayer(before) ? before : undefined;
    const z = AirspaceLayer.MIN_Z, add0 = l => m.addLayer({ source: 'airspaces', minzoom: z, ...l }, at);
    const is = p => ['==', ['get', p], true];
    const ign = is('ign'), low = is('low'), color = ['get', 'color'];
    // une zone « par NOTAM » dont les NOTAM sont finis n'est pas dessinée (look : hide)
    const shown = ['!=', ['get', 'hide'], true];
    const add = l => add0({ ...l, filter: l.filter ? ['all', shown, l.filter] : shown });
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
      const P = f.properties, key = [P.name, P.lower, P.upper, P.nt ?? ''].join('|');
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
      if (z.nt) {
        // le texte du NOTAM tel que reçu, en texte (jamais en HTML)
        const pre = document.createElement('div');
        pre.className = 'asp-notam';
        pre.textContent = String(z.nt);
        d.append(pre);
        if (z.circle === true || z.circle === 'true') d.append(T.circle, document.createElement('br'));
      }
      if (z.zsm === true || z.zsm === 'true') d.append(document.createElement('br'), Object.assign(document.createElement('small'), { textContent: T.zsm }));
      if (z.nt || z.nIds) d.append(Object.assign(document.createElement('small'), { textContent: T.src.replace('{t}', when(Number(z.nAt))) }));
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
  const w = String(z.act ?? '').split(',').filter(Boolean).map(x => x.split('/').map(Number)).filter(([a, b]) => b > now).slice(0, 2);
  const watched = z.watch === true || z.watch === 'true';
  if (watched && !w.some(([a, b]) => a <= now && now < b) && now - Number(z.nAt || 0) >= NOTAM_TRUST_S) return T.notamOld;
  if (z.unconf === true || z.unconf === 'true') return T.unconf;
  const out = w.map(([a, b]) => T.act.replace('{a}', when(a)).replace('{b}', b >= 4102444800 ? '…' : when(b))).join(' ; ');
  return z.nIds ? [T.byNotam.replace('{n}', z.nIds), out].filter(Boolean).join(' · ') : out;
}

const when = t => new Date(t * 1000).toLocaleString(fr ? 'fr-FR' : 'en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** la boîte d'une zone [ouest, sud, est, nord], et son aire (degrés²) : les grandes dessinées d'abord */
function boxOf(f) {
  let w = 180, e = -180, s = 90, n = -90;
  for (const [x, y] of f.geometry.coordinates?.[0] ?? []) { w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y); }
  return [w, s, e, n];
}
function bboxArea(f) { const [w, s, e, n] = boxOf(f); return (e - w) * (n - s); }
