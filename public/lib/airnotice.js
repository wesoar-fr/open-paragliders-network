// Ce que la carte montre et ne montre pas des espaces aériens (WeSoar, 30/12/2026 : « préciser la source et si certaines
// zones ne sont pas affichées / disponibles / chargées […] pour prémunir le manque d'information ») : une pastille sur la
// carte, orange quand il manque quelque chose à l'écran, et au clic le détail. Refait le 02/01/2027 (« c'est pas clair ») :
// ce qui manque d'abord, en orange ; une ligne pour les zones, une pour les NOTAM, leur source et leur date à droite ; puis,
// repliés, les NOTAM à lire (leur zone n'est pas trouvée sur la carte), ceux dont la zone est déjà dessinée, et ce que la
// carte ne montre jamais.
// AirNotice.set(état) est appelé par airspaces.js ; noticeOf(état) est le calcul seul, sans page (testé).
// Les textes reçus (NOTAM) : toujours en texte, jamais en HTML.

const fr = /^fr/i.test(globalThis.navigator?.language ?? 'fr');
const F = {
  zoomAir: 'Zones : visibles de plus près', zoomNotam: 'NOTAM : visibles de plus près', loadAir: 'Zones : chargement…', loadNotam: 'NOTAM : chargement…',
  noAir: 'Zones pas chargées', partAir: 'Il manque des zones', emptyAir: 'Pas de zones publiées ici', offNotam: 'NOTAM pas affichés', noNotam: 'NOTAM pas chargés', partNotam: 'Il manque des NOTAM', oldNotam: 'NOTAM anciens',
  ok: 'Zones et NOTAM chargés', bare: ' · {n} à lire', title: 'Zones et NOTAM de cette vue', close: 'Fermer',
  hAir: 'Espaces aériens', hNotam: 'NOTAM',
  have: 'Chargés : {c}', old: '{c} : copie du {t}, pas mise à jour depuis', fail: '{c} : pas chargé, ses zones manquent', none: '{c} : rien de publié par openAIP',
  errAir: 'Le serveur ne répond pas, des zones peuvent manquer. Nouvel essai automatique.', noCountry: 'openAIP ne publie rien pour cette région : une carte vide ne veut pas dire un ciel libre.',
  empty: 'Aucune zone dans cette vue.', zoomL: 'Zoome sur une région pour les voir.', zsmOld: 'ZSM (gypaète) : copie d’openAIP, peut différer de celles de la FFVL',
  offNotamL: 'Ce serveur ne les affiche pas.', loadL: 'Chargement…',
  drawn0: 'Aucun à dessiner ici.', drawn1: '1 dessiné sur la carte.', drawn: '{n} dessinés sur la carte.', allMiss: 'Pas chargés : le SIA ou le serveur ne répond pas. Nouvel essai automatique.',
  partMiss: 'Une partie de la vue n’a pas répondu : des NOTAM y manquent. Nouvel essai automatique.', clip: 'Vue trop large : les NOTAM des bords ne sont pas chargés.', oldL: 'Reçus il y a plus de 6 h : un NOTAM plus récent peut manquer.',
  bad1: '1 NOTAM illisible, pas affiché.', bad: '{n} NOTAM illisibles, pas affichés.', unconf1: '1 zone en gris : elle s’active par NOTAM et aucun n’a été reçu.', unconf: '{n} zones en gris : elles s’activent par NOTAM et aucun n’a été reçu.',
  hBare: 'À lire : NOTAM dont la zone n’est pas trouvée sur la carte ({n})', bareL: 'Leur texte ne donne pas de coordonnées. La zone peut manquer sur la carte : lis le texte.', part: 'Sur la carte en partie : {z}', more: '… et {n} autres',
  hOn: 'NOTAM dont la zone est déjà sur la carte ({n})', onL: 'Leur texte ne donne pas de coordonnées, mais openAIP a leur zone :',
  hNever: 'Ce que cette carte ne montre pas',
  never: ['Les zones qui commencent au-dessus du FL195, les FIR, les SIV et les routes', 'Les zones temporaires publiées après la dernière lecture d’openAIP (une par jour)', 'Les NOTAM qui commencent dans plus de 48 h', 'Les NOTAM d’aérodrome, de radio et de procédure', 'Les restrictions publiées ailleurs (arrêtés, consignes locales)'],
  until: 'jusqu’au {b}', from: 'du {a} au {b}', perm: 'permanent', perm2: 'à partir du {a}',
  src: 'Sources : openAIP (CC BY-NC 4.0), SIA (NOTAM), SpotAiR – FFVL (ZSM). Les sources officielles font foi : ', sofia: 'SOFIA-Briefing',
};
const E = {
  zoomAir: 'Airspaces: visible closer in', zoomNotam: 'NOTAMs: visible closer in', loadAir: 'Airspaces: loading…', loadNotam: 'NOTAMs: loading…',
  noAir: 'Airspaces not loaded', partAir: 'Some airspaces are missing', emptyAir: 'No airspace published here', offNotam: 'NOTAMs not shown', noNotam: 'NOTAMs not loaded', partNotam: 'Some NOTAMs are missing', oldNotam: 'Old NOTAMs',
  ok: 'Airspaces and NOTAMs loaded', bare: ' · {n} to read', title: 'Airspaces and NOTAMs in this view', close: 'Close',
  hAir: 'Airspaces', hNotam: 'NOTAMs',
  have: 'Loaded: {c}', old: '{c}: copy of {t}, not updated since', fail: '{c}: not loaded, its areas are missing', none: '{c}: nothing published by openAIP',
  errAir: 'The server does not answer, areas may be missing. Trying again by itself.', noCountry: 'openAIP publishes nothing for this region: an empty map does not mean a free sky.',
  empty: 'No area in this view.', zoomL: 'Zoom in on a region to see them.', zsmOld: 'ZSM (bearded vulture): openAIP’s copy, may differ from the FFVL’s',
  offNotamL: 'This server does not show them.', loadL: 'Loading…',
  drawn0: 'None to draw here.', drawn1: '1 drawn on the map.', drawn: '{n} drawn on the map.', allMiss: 'Not loaded: the SIA or the server does not answer. Trying again by itself.',
  partMiss: 'Part of the view has no answer: NOTAMs are missing there. Trying again by itself.', clip: 'View too wide: the NOTAMs at its edges are not loaded.', oldL: 'Received over 6 h ago: a newer NOTAM may be missing.',
  bad1: '1 NOTAM could not be read, not shown.', bad: '{n} NOTAMs could not be read, not shown.', unconf1: '1 area in grey: activated by NOTAM, and none was received.', unconf: '{n} areas in grey: activated by NOTAM, and none was received.',
  hBare: 'To read: NOTAMs with no area found on the map ({n})', bareL: 'Their text gives no coordinates. The area may be missing on the map: read the text.', part: 'Partly on the map: {z}', more: '… and {n} more',
  hOn: 'NOTAMs already on the map ({n})', onL: 'Their text gives no coordinates, but openAIP has their area:',
  hNever: 'What this map does not show',
  never: ['Areas starting above FL195, FIRs, flight information sectors and airways', 'Temporary areas published after openAIP was last read (once a day)', 'NOTAMs starting in more than 48 h', 'Aerodrome, radio and procedure NOTAMs', 'Restrictions published elsewhere (local orders and rules)'],
  until: 'until {b}', from: '{a} to {b}', perm: 'permanent', perm2: 'from {a}',
  src: 'Sources: openAIP (CC BY-NC 4.0), French SIA (NOTAMs), SpotAiR – FFVL (ZSM). The official sources prevail: ', sofia: 'SOFIA-Briefing',
};
const put = (s, v) => s.replace(/\{(\w+)\}/g, (_, k) => String(v[k] ?? ''));
const OLD_S = 6 * 3600;

const inter = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];

/**
 * L'état des données en textes. `s` : { now (s), view [ouest, sud, est, nord],
 *   air : { zoom (assez près), some (au moins une zone dans la vue), loading, error, isos : [{ iso, state, checked }] | null, zsm : { source, at } | null },
 *   notam : { off, zoom, loading, error, at (la plus vieille réponse, s), box (les cases demandées), missing : [cases], bad, drawn, unconfirmed, texts (dans la vue), more (autres, pas envoyés) } }
 *   un texte avec `on` (les zones d'openAIP qui sont les siennes, notams.ts drawnFor) et sans `part` est déjà dessiné.
 * Rend la pastille (`text`, `warn`, `busy`) et le détail (`air`, `notams` : [{ text, warn }], les manques d'abord ; `airAt`,
 * `notamAt` : source et date ; `bare` : à lire ; `on` : déjà dessinés).
 */
export function noticeOf(s, T = fr ? F : E, name = countryName, when = dateTime, hour = hourOf) {
  const air = [], notams = [], A = s.air, N = s.notam;
  const say = (list, text, warn = false) => list.push({ text, warn });
  const many = (one, more, n) => (n === 1 ? one : put(more, { n }));
  let chip = null;
  const got = N.zoom && N.at > 0, on = got ? N.texts.filter(x => x.on?.length && !x.part) : [], read = got ? N.texts.filter(x => !on.includes(x)) : [];
  const bare = got ? read.length + N.more : 0;
  const lead = (text, warn = true, busy = false) => { chip ??= { text, warn, busy }; };

  // les espaces aériens
  const isos = A.isos ?? [], failed = isos.filter(c => c.state === 'failed'), ok = isos.filter(c => c.state === 'ok'), have = isos.filter(c => c.state === 'ok' || c.state === 'old');
  if (!A.zoom) { say(air, T.zoomL); lead(T.zoomAir, false); }
  else {
    if (A.error) { say(air, T.errAir, true); lead(T.noAir); }
    else if (A.isos && !failed.length && !have.length) { say(air, T.noCountry, true); lead(T.emptyAir); }
    else if (failed.length) lead(have.length ? T.partAir : T.noAir);
    for (const c of isos) if (c.state === 'failed' || c.state === 'old') say(air, put(c.state === 'old' ? T.old : T.fail, { c: name(c.iso), t: when(c.checked, false) }), true);
    if (ok.length) say(air, put(T.have, { c: ok.map(c => name(c.iso)).join(', ') }));
    for (const c of isos) if (have.length && !['failed', 'old', 'ok'].includes(c.state)) say(air, put(T.none, { c: name(c.iso) }));
    if (have.length && !failed.length && !A.some && !A.loading && !A.error) say(air, T.empty);
    if (A.loading && !have.length) say(air, T.loadL);
    if (A.zsm && A.zsm.source !== 'spotair' && isos.some(c => c.iso === 'FR')) say(air, T.zsmOld);
  }

  // les NOTAM
  const miss = (N.missing ?? []).filter(b => inter(b, s.view)), all = N.error || (N.box && !N.at && miss.length > 0);
  const clip = N.box && (s.view[0] < N.box[0] || s.view[1] < N.box[1] || s.view[2] > N.box[2] || s.view[3] > N.box[3]);
  if (N.off) { say(notams, T.offNotamL, true); if (A.zoom) lead(T.offNotam); }
  else if (!N.zoom) { say(notams, T.zoomL); if (A.zoom) lead(T.zoomNotam, false); }
  else if (N.loading && !N.at) { say(notams, T.loadL); lead(T.loadNotam, false, true); }
  else if (all) { say(notams, T.allMiss, true); lead(T.noNotam); }
  else if (N.at) {
    if (miss.length && !N.loading) say(notams, T.partMiss, true);
    if (clip) say(notams, T.clip, true);
    if (miss.length || clip) { if (N.loading && !clip) lead(T.loadNotam, false, true); else lead(T.partNotam); }
    if (s.now - N.at >= OLD_S) { say(notams, T.oldL, true); lead(T.oldNotam); }
    if (N.bad) { say(notams, many(T.bad1, T.bad, N.bad), true); lead(T.partNotam); }
    say(notams, N.drawn ? many(T.drawn1, T.drawn, N.drawn) : T.drawn0);
    if (N.unconfirmed) say(notams, many(T.unconf1, T.unconf, N.unconfirmed));
    if (miss.length && N.loading) say(notams, T.loadL);
  }
  if (A.zoom && A.loading) lead(T.loadAir, false, true);
  // les NOTAM à lire : dits, sans orange (il y en a presque partout, les annonces de SUP AIP)
  if (N.at) lead(T.ok + (bare ? put(T.bare, { n: bare }) : ''), false);
  chip ??= { text: T.hAir, warn: false, busy: false };
  const last = ok.length ? Math.min(...ok.map(c => c.checked)) : 0;
  return {
    ...chip, air, notams,
    airAt: A.zoom ? 'openAIP' + (last ? ` · ${when(last, false)}` : '') : '', notamAt: got ? `SIA · ${s.now - N.at < 12 * 3600 ? hour(N.at) : when(N.at)}` : '',
    bare: { count: bare, texts: read }, on,
  };
}

const LOCALE = fr ? 'fr-FR' : 'en-GB';
const hourOf = t => new Date(t * 1000).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' });
export const dateTime = (t, time = true) => new Date(t * 1000).toLocaleString(LOCALE, { day: 'numeric', month: 'short', ...(new Date(t * 1000).getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }), ...(time ? { hour: '2-digit', minute: '2-digit' } : {}) });
function countryName(iso) { try { return new Intl.DisplayNames([LOCALE], { type: 'region' }).of(iso) ?? iso; } catch { return iso; } }

const CSS = `
.air-note{font:13px/1.4 system-ui,sans-serif;color:#1d2330}
.maplibregl-ctrl-top-left .air-note{max-width:min(340px,calc(100vw - 70px))}
.air-chip{display:flex;align-items:center;gap:7px;max-width:100%;padding:5px 11px;border:0;border-radius:999px;background:rgba(255,255,255,.95);color:#1d2330;box-shadow:0 1px 6px rgba(0,0,0,.25);font:600 12.5px/1.3 system-ui,sans-serif;text-align:left;cursor:pointer}
.air-chip:focus-visible{outline:2px solid #0b6bcb;outline-offset:2px}
.air-chip i{flex:none;width:9px;height:9px;border-radius:50%;background:#8a94a6}
.air-chip.warn{background:#fff1dc;color:#7a3d00}
.air-chip.warn i{background:#e8590c}
/* plus précis que « .maplibregl-ctrl button:not(:disabled):hover » de MapLibre, qui rendait la pastille transparente */
.air-note button.air-chip:not(:disabled):hover{background:#e6edf6}
.air-note button.air-chip.warn:not(:disabled):hover{background:#ffdfb3}
.air-panel{margin-top:6px;padding:10px 12px;overflow:auto;border-radius:10px;background:#fff;box-shadow:0 2px 14px rgba(0,0,0,.28)}
.air-panel header{display:flex;align-items:center;gap:8px;font-weight:700}
.air-panel header span{flex:1}
.air-panel header button{padding:0 6px;border:0;background:none;color:#677085;font-size:16px;cursor:pointer}
.air-panel h4{display:flex;align-items:baseline;gap:10px;margin:12px 0 2px;font-size:13px}
.air-panel h4 small{margin-left:auto;color:#677085;font-size:12px;font-weight:500}
.air-panel p{margin:2px 0;color:#4a5262;font-size:12.5px}
.air-panel p.warn{color:#9a4600;font-weight:600}
.air-panel details{font-size:12.5px}
.air-panel summary{cursor:pointer;color:#4a5262}
.air-panel .sec{margin-top:10px;padding-top:8px;border-top:1px solid #e2e4e9}
.air-panel .sec+.sec{margin-top:8px}
.air-panel .sec>summary{color:#1d2330;font-weight:600}
.air-panel .sec details{margin:6px 0 6px 12px}
.air-panel .sec ul{margin:4px 0 0;padding-left:18px;color:#4a5262}
.air-panel .sec li{margin:3px 0}
.air-panel .foot{margin-top:10px;padding-top:8px;border-top:1px solid #e2e4e9;color:#677085;font-size:11.5px}
.air-panel summary b{color:#1d2330}
.air-panel pre{margin:4px 0;white-space:pre-wrap;overflow-wrap:anywhere;font:11px/1.3 ui-monospace,Menlo,Consolas,monospace;color:#3b4150}
.air-panel a{color:#0b6bcb}
@media (max-width:700px){.maplibregl-ctrl-top-left .air-note{margin-top:46px}}`;

const el = (tag, props = {}, ...kids) => { const e = document.createElement(tag); Object.assign(e, props); e.append(...kids); return e; };

/** la pastille et son panneau, posés en haut à gauche de la carte */
export class AirNotice {
  constructor() { this.last = ''; this.open = false; }

  onAdd() {
    if (!document.getElementById('air-note-css')) document.head.append(el('style', { id: 'air-note-css', textContent: CSS }));
    this.chip = el('button', { type: 'button', className: 'air-chip' });
    this.chip.setAttribute('aria-expanded', 'false');
    this.panel = el('div', { className: 'air-panel', hidden: true });
    this.chip.addEventListener('click', () => this.show(!this.open));
    this.box = el('div', { className: 'maplibregl-ctrl air-note' }, this.chip, this.panel);
    return this.box;
  }

  onRemove() { this.box.remove(); }

  show(on) {
    this.open = on;
    this.panel.hidden = !on;
    // dans la carte, même petite (téléphone), et par-dessus les crédits et l'échelle
    this.box.parentElement.style.zIndex = on ? '4' : '';
    if (on) this.panel.style.maxHeight = Math.max(120, Math.min(480, this.box.closest('.maplibregl-map').clientHeight - this.box.offsetTop - this.chip.offsetHeight - 18)) + 'px';
    this.chip.setAttribute('aria-expanded', String(on));
  }

  /** redessiné seulement quand un texte a changé : un NOTAM ouvert reste ouvert, le panneau ne saute pas */
  set(state) {
    const T = fr ? F : E, n = noticeOf(state), key = JSON.stringify(n);
    if (key === this.last) return;
    this.last = key;
    this.chip.className = 'air-chip' + (n.warn ? ' warn' : '');
    this.chip.replaceChildren(n.busy ? el('span', { className: 'map-spin' }) : el('i'), n.text);
    const opened = new Set([...this.panel.querySelectorAll('details[open]')].map(d => d.dataset.n)), top = this.panel.scrollTop;
    const lines = list => list.map(l => el('p', { className: l.warn ? 'warn' : '', textContent: l.text }));
    const fold = (n, className, head, ...kids) => { const d = el('details', { className, open: opened.has(n) }, el('summary', {}, ...head), ...kids); d.dataset.n = n; return d; };
    const shut = el('button', { type: 'button', textContent: '✕' });
    shut.setAttribute('aria-label', T.close);
    shut.addEventListener('click', () => { this.show(false); this.chip.focus(); });
    const kids = [el('header', {}, el('span', { textContent: T.title }), shut),
      el('h4', {}, T.hAir, el('small', { textContent: n.airAt })), ...lines(n.air), el('h4', {}, T.hNotam, el('small', { textContent: n.notamAt })), ...lines(n.notams)];
    // un NOTAM : son numéro, ses hauteurs, ce qu'il annonce, jusqu'à quand ; son texte entier, tel que reçu, en l'ouvrant
    const notam = (x, what) => fold(x.name, '', [el('b', { textContent: x.name }), span(x.text), el('br'), what, el('br'), period(x.act, T)], el('pre', { textContent: x.text }));
    if (n.bare.count) {
      const list = n.bare.texts.map(x => notam(x, subject(x.text) + (x.on?.length ? ' ' + put(T.part, { z: x.on.join(', ') }) : '')));
      if (n.bare.count > n.bare.texts.length) list.push(el('p', { textContent: put(T.more, { n: n.bare.count - n.bare.texts.length }) }));
      kids.push(fold('bare', 'sec', [put(T.hBare, { n: n.bare.count })], el('p', { textContent: T.bareL }), ...list));
    }
    if (n.on.length) kids.push(fold('on', 'sec', [put(T.hOn, { n: n.on.length })], el('p', { textContent: T.onL }), ...n.on.map(x => notam(x, x.on.join(', ')))));
    kids.push(fold('never', 'sec', [T.hNever], el('ul', {}, ...T.never.map(t => el('li', { textContent: t })))),
      el('p', { className: 'foot' }, T.src, el('a', { href: 'https://sofia-briefing.aviation-civile.gouv.fr', target: '_blank', rel: 'noopener noreferrer', textContent: T.sofia })));
    this.panel.replaceChildren(...kids);
    this.panel.scrollTop = top;
  }
}

/** le début de l'item E) d'un NOTAM, son objet, sans l'annonce « TRIGGER NOTAM - AIP SUP 052/26 : » */
function subject(text) {
  const e = (/\bE\)([^]*?)(?=\n[FG]\)|$)/.exec(text)?.[1] ?? text).replace(/\s+/g, ' ').trim();
  const t = e.replace(/^TRIGGER NOTAM[ -]*(?:AIP SUP \d+\/\d+)?(?: CHANGED)?\s*[:.]?\s*/, '') || e;
  return t.length > 110 ? t.slice(0, 109).trimEnd() + '…' : t;
}

/** ses hauteurs telles qu'écrites, items F) et G) */
function span(text) {
  const m = /\bF\)\s*([^\n]*?)\s*\bG\)\s*([^\n]*)/.exec(text);
  return m ? ` · ${m[1]} – ${m[2].trim()}` : '';
}

/** la première fenêtre pas finie d'un NOTAM */
function period(act, T) {
  const now = Date.now() / 1000, w = String(act ?? '').split(',').map(x => x.split('/').map(Number)).find(([, b]) => b > now);
  if (!w) return '';
  const a = dateTime(w[0]), b = dateTime(w[1]), perm = w[1] >= 4102444800;
  return put(w[0] <= now ? (perm ? T.perm : T.until) : perm ? T.perm2 : T.from, { a, b });
}
