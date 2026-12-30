// Ce que la carte montre et ne montre pas des espaces aériens (WeSoar, 30/12/2026 : « préciser la source et si certaines
// zones ne sont pas affichées / disponibles / chargées […] pour prémunir le manque d'information ») : une pastille sur la
// carte, orange quand il manque quelque chose à l'écran, et au clic le détail : d'où et de quand viennent les zones et les
// NOTAM, ce qui n'est pas arrivé, les NOTAM sans tracé avec leur texte, ce que la carte ne montre jamais.
// AirNotice.set(état) est appelé par airspaces.js ; noticeOf(état) est le calcul seul, sans page (testé).
// Les textes reçus (NOTAM) : toujours en texte, jamais en HTML.

const fr = /^fr/i.test(globalThis.navigator?.language ?? 'fr');
const F = {
  zoomAir: 'Espaces aériens : visibles de plus près', zoomNotam: 'NOTAM : visibles de plus près', loadAir: 'Espaces aériens : chargement…', loadNotam: 'NOTAM : chargement…',
  noAir: 'Espaces aériens pas chargés', partAir: 'Espaces aériens incomplets', emptyAir: 'Pas d’espaces aériens publiés ici', offNotam: 'NOTAM pas affichés', noNotam: 'NOTAM pas chargés', partNotam: 'NOTAM incomplets', oldNotam: 'NOTAM anciens',
  bare: ' · {n} sans tracé', ok: 'NOTAM reçus à {t}', title: 'Zones affichées et sources', close: 'Fermer',
  hAir: 'Espaces aériens', hNotam: 'NOTAM', hBare: 'NOTAM sans tracé ici ({n})', hNever: 'Jamais affiché sur cette carte',
  srcAir: 'Source : openAIP (CC BY-NC 4.0), relu une fois par mois. Une zone temporaire publiée depuis peut manquer.',
  dlOk: '{c} : relu le {t}', dlOld: '{c} : pas relu depuis le {t}, la copie de cette date est affichée', dlFail: '{c} : pas chargé, ses zones manquent', dlNone: '{c} : aucune zone publiée par openAIP',
  errAir: 'Le serveur n’a pas répondu : les zones de cette vue peuvent manquer. Nouvel essai automatique.', noCountry: 'openAIP ne publie aucune zone pour cette région : l’absence de zone sur la carte ne veut pas dire que l’espace est libre.',
  empty: 'Aucune zone d’openAIP dans cette vue.', zoomAirL: 'Les zones se chargent quand on zoome sur une région.', zsm: 'ZSM (gypaète) : SpotAiR – FFVL, lues le {t}', zsmOld: 'ZSM (gypaète) : copie d’openAIP, qui peut différer des ZSM actives de la FFVL',
  srcNotam: 'Source : SIA (SOFIA-Briefing, DGAC), NOTAM des 48 h à venir, relus toutes les heures.', offNotamL: 'Ce serveur n’affiche pas les NOTAM.', zoomNotamL: 'Les NOTAM se chargent quand on zoome un peu plus.',
  loadNotamL: 'En cours de réception.', gotNotam: 'Reçus le {t} · {n} sur la carte', allMiss: 'Pas chargés pour cette vue : le SIA ou le serveur ne répond pas. Nouvel essai automatique.',
  partMiss: 'Une partie de la vue n’a pas de réponse : des NOTAM y manquent. Nouvel essai automatique.', clip: 'La vue est trop large : les NOTAM de ses bords ne sont pas chargés.', oldL: 'Ils ont plus de 6 h : un NOTAM publié depuis peut manquer.',
  bad: '{n} NOTAM impossibles à lire', unconf: 'Zones activées par NOTAM, sans NOTAM reçu (grisées, « activation non confirmée ») : {n}',
  bareL: 'Leur texte ne donne pas de contour qu’on puisse dessiner : ils ne sont pas sur la carte. Beaucoup annoncent une zone temporaire d’un SUP AIP, qu’openAIP n’a pas toujours.', more: '… et {n} autres', act: '{a} → {b}',
  never: ['Zones qui commencent au-dessus du FL195, FIR, secteurs d’information (SIV) et routes', 'NOTAM d’aérodrome, de radio et de procédure', 'Restrictions publiées ailleurs que chez openAIP et le SIA (arrêtés, consignes locales)'],
  foot: 'Pour information : les sources officielles font foi.', sofia: 'SOFIA-Briefing',
};
const E = {
  zoomAir: 'Airspaces: visible closer in', zoomNotam: 'NOTAMs: visible closer in', loadAir: 'Airspaces: loading…', loadNotam: 'NOTAMs: loading…',
  noAir: 'Airspaces not loaded', partAir: 'Airspaces incomplete', emptyAir: 'No airspace published here', offNotam: 'NOTAMs not shown', noNotam: 'NOTAMs not loaded', partNotam: 'NOTAMs incomplete', oldNotam: 'Old NOTAMs',
  bare: ' · {n} not drawn', ok: 'NOTAMs received at {t}', title: 'Areas shown and sources', close: 'Close',
  hAir: 'Airspaces', hNotam: 'NOTAMs', hBare: 'NOTAMs not drawn here ({n})', hNever: 'Never shown on this map',
  srcAir: 'Source: openAIP (CC BY-NC 4.0), read again once a month. A temporary area published since may be missing.',
  dlOk: '{c}: read on {t}', dlOld: '{c}: not read again since {t}, that copy is shown', dlFail: '{c}: not loaded, its areas are missing', dlNone: '{c}: no area published by openAIP',
  errAir: 'The server did not answer: areas of this view may be missing. Trying again by itself.', noCountry: 'openAIP publishes no area for this region: no area on the map does not mean the airspace is free.',
  empty: 'No openAIP area in this view.', zoomAirL: 'Areas load once you zoom in on a region.', zsm: 'ZSM (bearded vulture): SpotAiR – FFVL, read on {t}', zsmOld: 'ZSM (bearded vulture): openAIP’s copy, which may differ from the FFVL’s active ZSM',
  srcNotam: 'Source: French SIA (SOFIA-Briefing, DGAC), NOTAMs of the next 48 h, read again every hour.', offNotamL: 'This server does not show NOTAMs.', zoomNotamL: 'NOTAMs load once you zoom in a little more.',
  loadNotamL: 'Being received.', gotNotam: 'Received on {t} · {n} on the map', allMiss: 'Not loaded for this view: the SIA or the server does not answer. Trying again by itself.',
  partMiss: 'Part of the view has no answer: NOTAMs are missing there. Trying again by itself.', clip: 'The view is too wide: the NOTAMs at its edges are not loaded.', oldL: 'They are over 6 h old: a NOTAM published since may be missing.',
  bad: '{n} NOTAMs could not be read', unconf: 'Areas activated by NOTAM, none received (greyed, « activation not confirmed »): {n}',
  bareL: 'Their text gives no outline that can be drawn: they are not on the map. Many announce a temporary area of an AIP SUP, which openAIP does not always have.', more: '… and {n} more', act: '{a} → {b}',
  never: ['Areas starting above FL195, FIRs, flight information sectors and airways', 'Aerodrome, radio and procedure NOTAMs', 'Restrictions published elsewhere than openAIP and the SIA (local orders and rules)'],
  foot: 'For information: the official sources prevail.', sofia: 'SOFIA-Briefing',
};
const put = (s, v) => s.replace(/\{(\w+)\}/g, (_, k) => String(v[k] ?? ''));
const OLD_S = 6 * 3600;

const inter = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];

/**
 * L'état des données en textes. `s` : { now (s), view [ouest, sud, est, nord],
 *   air : { zoom (assez près), some (au moins une zone dans la vue), loading, error, isos : [{ iso, state, checked }] | null, zsm : { source, at } | null },
 *   notam : { off, zoom, loading, error, at (la plus vieille réponse, s), box (les cases demandées), missing : [cases], bad, drawn, unconfirmed, texts (dans la vue), more (autres, pas envoyés) } }
 * Rend la pastille (`text`, `warn`, `busy`) et le détail (`air`, `notams` : [{ text, warn }], `bare`).
 */
export function noticeOf(s, T = fr ? F : E, name = countryName, when = dateTime, hour = hourOf) {
  const air = [], notams = [], A = s.air, N = s.notam;
  const say = (list, text, warn = false) => list.push({ text, warn });
  let chip = null;
  const bare = N.zoom && N.at ? N.texts.length + N.more : 0;
  const lead = (text, warn = true, busy = false) => { chip ??= { text, warn, busy }; };

  // les espaces aériens
  const isos = A.isos ?? [], failed = isos.filter(c => c.state === 'failed'), have = isos.filter(c => c.state === 'ok' || c.state === 'old');
  if (!A.zoom) { say(air, T.zoomAirL); lead(T.zoomAir, false); }
  else {
    if (A.error) { say(air, T.errAir, true); lead(T.noAir); }
    else if (A.isos && !failed.length && !have.length) { say(air, T.noCountry, true); lead(T.emptyAir); }
    else if (failed.length) lead(have.length ? T.partAir : T.noAir);
    for (const c of isos) {
      const v = { c: name(c.iso), t: when(c.checked, false) };
      if (c.state === 'failed') say(air, put(T.dlFail, v), true);
      else if (c.state === 'old') say(air, put(T.dlOld, v), true);
      else if (c.state === 'ok') say(air, put(T.dlOk, v));
      else if (have.length) say(air, put(T.dlNone, v));
    }
    if (have.length && !failed.length && !A.some && !A.loading && !A.error) say(air, T.empty);
    if (A.zsm && isos.some(c => c.iso === 'FR')) say(air, A.zsm.source === 'spotair' ? put(T.zsm, { t: when(A.zsm.at, false) }) : T.zsmOld);
  }
  say(air, T.srcAir);

  // les NOTAM
  const miss = (N.missing ?? []).filter(b => inter(b, s.view)), all = N.error || (N.box && !N.at && miss.length > 0);
  const clip = N.box && (s.view[0] < N.box[0] || s.view[1] < N.box[1] || s.view[2] > N.box[2] || s.view[3] > N.box[3]);
  if (N.off) { say(notams, T.offNotamL, true); if (A.zoom) lead(T.offNotam); }
  else if (!N.zoom) { say(notams, T.zoomNotamL); if (A.zoom) lead(T.zoomNotam, false); }
  else if (N.loading && !N.at) { say(notams, T.loadNotamL); lead(T.loadNotam, false, true); }
  else if (all) { say(notams, T.allMiss, true); lead(T.noNotam); }
  else if (N.at) {
    say(notams, put(T.gotNotam, { t: when(N.at), n: N.drawn }));
    if (miss.length) { if (N.loading) say(notams, T.loadNotamL); else say(notams, T.partMiss, true); }
    if (clip) say(notams, T.clip, true);
    if (miss.length || clip) { if (N.loading && !clip) lead(T.loadNotam, false, true); else lead(T.partNotam); }
    if (s.now - N.at >= OLD_S) { say(notams, T.oldL, true); lead(T.oldNotam); }
    if (N.unconfirmed) say(notams, put(T.unconf, { n: N.unconfirmed }), true);
    if (N.bad) { say(notams, put(T.bad, { n: N.bad }), true); lead(T.partNotam); }
  }
  if (!N.off) say(notams, T.srcNotam);
  if (A.zoom && A.loading) lead(T.loadAir, false, true);
  // les NOTAM sans tracé : dits, sans orange (il y en a presque partout, les annonces de SUP AIP)
  if (N.at) lead(put(T.ok, { t: hour(N.at) }) + (bare ? put(T.bare, { n: bare }) : ''), false);
  chip ??= { text: T.hAir, warn: false, busy: false };
  return { ...chip, air, notams, bare: { count: bare, texts: bare ? N.texts : [] } };
}

const LOCALE = fr ? 'fr-FR' : 'en-GB';
const hourOf = t => new Date(t * 1000).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' });
export const dateTime = (t, time = true) => new Date(t * 1000).toLocaleString(LOCALE, { day: 'numeric', month: 'short', ...(new Date(t * 1000).getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }), ...(time ? { hour: '2-digit', minute: '2-digit' } : {}) });
function countryName(iso) { try { return new Intl.DisplayNames([LOCALE], { type: 'region' }).of(iso) ?? iso; } catch { return iso; } }

const CSS = `
.air-note{font:13px/1.4 system-ui,sans-serif;color:#1d2330}
.maplibregl-ctrl-top-left .air-note{max-width:min(340px,calc(100vw - 70px))}
.air-chip{display:flex;align-items:center;gap:7px;max-width:100%;padding:5px 11px;border:0;border-radius:999px;background:rgba(255,255,255,.95);color:#1d2330;box-shadow:0 1px 6px rgba(0,0,0,.25);font:600 12.5px/1.3 system-ui,sans-serif;text-align:left;cursor:pointer}
.air-chip:hover{background:#fff}
.air-chip:focus-visible{outline:2px solid #0b6bcb;outline-offset:2px}
.air-chip i{flex:none;width:9px;height:9px;border-radius:50%;background:#8a94a6}
.air-chip.warn{background:#fff1dc;color:#7a3d00}
.air-chip.warn i{background:#e8590c}
.air-panel{margin-top:6px;padding:10px 12px;overflow:auto;border-radius:10px;background:#fff;box-shadow:0 2px 14px rgba(0,0,0,.28)}
.air-panel header{display:flex;align-items:center;gap:8px;font-weight:700}
.air-panel header span{flex:1}
.air-panel header button{padding:0 6px;border:0;background:none;color:#677085;font-size:16px;cursor:pointer}
.air-panel h4{margin:10px 0 3px;font-size:12.5px}
.air-panel p{margin:2px 0;color:#4a5262;font-size:12.5px}
.air-panel p.warn{color:#9a4600;font-weight:600}
.air-panel details{margin:3px 0;font-size:12.5px}
.air-panel summary{cursor:pointer;color:#4a5262}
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
    const shut = el('button', { type: 'button', textContent: '✕' });
    shut.setAttribute('aria-label', T.close);
    shut.addEventListener('click', () => { this.show(false); this.chip.focus(); });
    const kids = [el('header', {}, el('span', { textContent: T.title }), shut), el('h4', { textContent: T.hAir }), ...lines(n.air), el('h4', { textContent: T.hNotam }), ...lines(n.notams)];
    if (n.bare.count) {
      kids.push(el('h4', { textContent: put(T.hBare, { n: n.bare.count }) }), el('p', { textContent: T.bareL }));
      for (const x of n.bare.texts) {
        const d = el('details', {}, el('summary', {}, el('b', { textContent: x.name }), ' · ' + period(x.act, T), el('br'), subject(x.text)), el('pre', { textContent: x.text }));
        d.dataset.n = x.name;
        d.open = opened.has(x.name);
        kids.push(d);
      }
      if (n.bare.count > n.bare.texts.length) kids.push(el('p', { textContent: put(T.more, { n: n.bare.count - n.bare.texts.length }) }));
    }
    kids.push(el('h4', { textContent: T.hNever }), ...T.never.map(t => el('p', { textContent: t })),
      el('p', {}, T.foot + ' ', el('a', { href: 'https://sofia-briefing.aviation-civile.gouv.fr', target: '_blank', rel: 'noopener noreferrer', textContent: T.sofia })));
    this.panel.replaceChildren(...kids);
    this.panel.scrollTop = top;
  }
}

/** le début de l'item E) d'un NOTAM, son objet */
function subject(text) {
  const e = (/\bE\)([^]*?)(?=\n[FG]\)|$)/.exec(text)?.[1] ?? text).replace(/\s+/g, ' ').trim();
  return e.length > 95 ? e.slice(0, 94).trimEnd() + '…' : e;
}

/** la première fenêtre pas finie d'un NOTAM */
function period(act, T) {
  const now = Date.now() / 1000, w = String(act ?? '').split(',').map(x => x.split('/').map(Number)).find(([, b]) => b > now);
  return w ? put(T.act, { a: dateTime(w[0]), b: w[1] >= 4102444800 ? '…' : dateTime(w[1]) }) : '';
}
