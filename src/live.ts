// La mémoire du direct : la trace récente de chaque pilote (LIVE_WINDOW_MIN) et le journal des points dans leur ordre
// d'arrivée. Chaque abonné garde un curseur (le numéro du dernier point reçu) : ce qu'il lui faut ensuite, c'est le
// journal après son curseur. Après une coupure réseau, il redonne son curseur (`since`) et reçoit tout ce qui est
// arrivé entre-temps, rien de plus ; un curseur trop vieux (sorti de la fenêtre, serveur redémarré) donne une image
// complète (`reset`). Un pilote vu pour la première fois arrive avec sa trace (`trail`).

import { inBox, wire, type BBox, type Fix, type WireFix } from './fix.ts';
import type { PilotStatus, Profile } from './profile.ts';

export interface LivePilot {
  pid: number;
  profile: Profile;
  pv: number;
  blocked: boolean;
  /** points de la fenêtre, triés par heure */
  track: Fix[];
  /** son logiciel le dit au sol depuis (s, l'heure de son premier point `gnd` après ses points publics) ; ne vaut que
   *  tant qu'aucun point public n'est plus récent (gndOf). 0 : jamais dit */
  gnd: number;
}

/** ce qu'un abonné a déjà : son curseur et les pilotes qu'il suit (pid → version du profil reçue) */
export interface SubState {
  bbox: BBox | null;
  /** trace envoyée avec un pilote nouveau (s) */
  trailS: number;
  /** un pilote dont le dernier point est plus vieux n'est pas envoyé (s) */
  maxAgeS: number;
  cursor: number;
  known: Map<number, number>;
  /** back-office : les pilotes bloqués aussi */
  admin: boolean;
  /** back-office, en entier ou en lecture : tous les pilotes et tous leurs points (ni allègement THIN, ni limite MAX_PILOTS) */
  full?: boolean;
  /** les pilotes dits au sol déjà annoncés à cet abonné (pid → gnd envoyé) */
  gnd?: Map<number, number>;
  /** heure du dernier point envoyé de chaque pilote (pid → s) : les pilotes loin du centre moins souvent (THIN) */
  sent?: Map<number, number>;
  /** ses amis (pid), envoyés avant les plus proches (MAX_PILOTS) */
  friends?: Set<number>;
  /** les MAX_PILOTS pilotes qu'il reçoit, choisis à `at` (s) */
  picked?: { at: number; pids: Set<number> };
}

/** un point toutes les `s` secondes au plus pour un pilote à plus de `km` du centre de la zone de l'abonné : à 1000
 *  pilotes dans les Alpes, une appli autour d'Annecy en recevait 140 chaque seconde (le pilote, 09/12/2026 : « plus de
 *  1000 pilotes en live en même temps dans les Alpes », d'accord pour envoyer moins souvent les pilotes éloignés). Les
 *  proches (risque de collision) tous, comme avant. Pas pour le back-office ni une zone qui est le monde entier */
export const THIN: readonly { km: number; s: number }[] = [{ km: 25, s: 15 }, { km: 10, s: 5 }];
/** MAX_PILOTS pilotes au plus envoyés à un abonné : ceux en SOS, puis ses amis (MAX_FRIENDS au plus, donnés à
 *  l'abonnement), puis les plus proches du centre de sa zone (sans zone : ceux au point le plus récent). Les autres ne lui
 *  sont pas envoyés du tout (le pilote, 10/12/2026 : « il faut que le live n'envoie jamais plus de 50 personnes de son
 *  côté », « il faut penser à prioriser les amis » ; avant, au-delà des 50 plus proches, un point toutes les 5 s). Revus
 *  toutes les PICK_EVERY s ; pas pour le back-office */
export const MAX_PILOTS = 50, MAX_FRIENDS = 15, PICK_EVERY = 10;
/** un pilote déjà envoyé compte à cette fraction de sa distance (de son âge sans zone) : deux pilotes autour du 50e rang
 *  n'entrent et ne sortent pas à chaque fois (sa trace repart à chaque entrée) */
const PICK_KEEP = 0.9;
/** la trace qui arrive avec un pilote nouveau, un point toutes les TRAIL_GAP s au plus même proche : c'est du passé.
 *  Après un redémarrage du serveur, 1000 applis qui se réabonnent à la fois recevaient 760 Mo (essai du 09/12/2026) */
export const TRAIL_GAP = 3;

/** distance (km) au centre de la zone de l'abonné ; 0 sans zone */
function kmFromCentre(b: BBox | null, lat: number, lon: number): number {
  if (!b) return 0;
  const cLat = (b[1] + b[3]) / 2;
  let cLon = b[0] <= b[2] ? (b[0] + b[2]) / 2 : (b[0] + b[2] + 360) / 2;
  if (cLon > 180) cLon -= 360;
  let dLon = Math.abs(lon - cLon);
  if (dLon > 180) dLon = 360 - dLon;
  return Math.hypot(lat - cLat, dLon * Math.cos((cLat * Math.PI) / 180)) * 111.32;
}

/** l'écart voulu entre deux points envoyés d'un pilote là (s ; 0 : tous) */
export function thinGap(sub: SubState, lat: number, lon: number): number {
  if (!sub.bbox || sub.full) return 0;
  const km = kmFromCentre(sub.bbox, lat, lon);
  for (const t of THIN) if (km > t.km) return t.s;
  return 0;
}

/** des identifiants de pilotes (« 12,34 » ou [12, "34"]) : les MAX_FRIENDS premiers valables */
export function parseFriends(v: unknown): Set<number> | undefined {
  const raw = Array.isArray(v) ? v : typeof v === 'string' && v ? v.split(',') : [];
  const ids = raw.map(x => Number(typeof x === 'string' ? x.trim() : x)).filter(n => Number.isSafeInteger(n) && n > 0);
  return ids.length ? new Set(ids.slice(0, MAX_FRIENDS)) : undefined;
}

/** les points (triés par heure) qu'il reçoit de ce pilote : un toutes les `gap` s au plus après le dernier envoyé
 *  (gap 0 : tous) */
function thinned(sub: SubState, pid: number, pts: WireFix[], gap: number): WireFix[] {
  const sent = (sub.sent ??= new Map());
  if (!pts.length) return pts;
  let at = sent.get(pid) ?? -Infinity;
  let out = pts;
  if (gap > 0) {
    out = [];
    for (const f of pts) if (f[0] >= at + gap) { out.push(f); at = f[0]; }
  }
  const last = out[out.length - 1];
  if (last && !(last[0] <= (sent.get(pid) ?? -Infinity))) sent.set(pid, last[0]);
  return out;
}

export interface PilotUpdate {
  id: string;
  /** points nouveaux, triés par heure ; ils peuvent être plus vieux que ceux déjà reçus (envoi en retard après une
   *  coupure du pilote) : à fusionner par heure */
  pts?: WireFix[];
  /** pts est la trace récente du pilote, pas la suite : elle remplace ce que l'abonné avait */
  trail?: true;
  p?: Profile;
  /** son logiciel le dit au sol depuis cette heure (s) : posé, plus aucun point ne viendra tant qu'il n'a pas redécollé
   *  (ses points au sol sont privés). Absent : en vol, ou son logiciel ne le dit pas */
  gnd?: number;
  /** pilote retiré (bloqué, effacé) : à enlever de la carte */
  gone?: true;
  blocked?: true;
}

export interface Update {
  /** le curseur à redonner (since) à la reconnexion */
  seq: number;
  now: number;
  /** image complète : l'abonné repart de zéro */
  reset?: true;
  pilots: PilotUpdate[];
}

/** premier index de `a[lo..]` dont la clé est ≥ v */
function lowerBound<T>(a: T[], lo: number, v: number, key: (x: T) => number): number {
  let hi = a.length;
  while (lo < hi) { const m = (lo + hi) >>> 1; if (key(a[m]) < v) lo = m + 1; else hi = m; }
  return lo;
}
const bySeq = (f: Fix) => f.seq, byTs = (f: Fix) => f.ts;

export class Live {
  readonly pilots = new Map<number, LivePilot>();
  /** points dans l'ordre d'arrivée ; journal[head..] est valable */
  private journal: Fix[] = [];
  private head = 0;
  /** tout point de numéro > floor encore dans la fenêtre est dans le journal : un curseur ≥ floor peut reprendre */
  floor: number;
  /** numéro du dernier point */
  seq: number;
  /** pilotes retirés : numéro au moment du retrait */
  private tombs: { at: number; pid: number }[] = [];
  /** états changés (posé OK, SOS ; gnd : dit au sol par son logiciel) : numéro au moment du changement */
  private notes: { at: number; pid: number; gnd?: true }[] = [];

  readonly windowS: number;
  readonly maxJournal: number;
  /** les points arrivés après un curseur, pilote par pilote, triés et mis au format d'envoi : les abonnés servis au même
   *  tour ont presque tous le même curseur (1000 pilotes, 1000 abonnés : sans cela le journal était relu par chacun) */
  private sinceCache = new Map<number, Map<number, { fixes: Fix[]; wired: WireFix[] }>>();
  private sinceAt = -1;

  constructor(windowS: number, startSeq = 0, maxJournal = 3_000_000) {
    this.windowS = windowS;
    this.maxJournal = maxJournal;
    this.floor = startSeq;
    this.seq = startSeq;
  }

  setPilot(pid: number, profile: Profile, pv: number, blocked: boolean): LivePilot {
    let p = this.pilots.get(pid);
    if (!p) { p = { pid, profile, pv, blocked, track: [], gnd: 0 }; this.pilots.set(pid, p); }
    else {
      // l'état n'est pas dans le profil enregistré : il reste quand le profil change
      p.profile = p.profile.status ? { ...profile, status: p.profile.status } : profile; p.pv = pv;
      if (blocked && !p.blocked) this.tombs.push({ at: this.seq, pid });
      p.blocked = blocked;
    }
    return p;
  }

  /** l'état du pilote a changé ; un pilote posé n'envoie plus de points : il part quand même aux abonnés (collect) */
  setStatus(pid: number, status: PilotStatus | null, pv: number) {
    const p = this.pilots.get(pid);
    if (!p) return;
    const { status: _old, ...profile } = p.profile;
    p.profile = status ? { ...profile, status } : profile;
    p.pv = pv;
    this.notes.push({ at: this.seq, pid });
    if (this.notes.length > 2000) this.notes.splice(0, 1000);
  }

  /** depuis quand son logiciel le dit au sol (s), 0 s'il a envoyé un point public depuis (il revole) ou ne l'a pas dit */
  gndOf(p: LivePilot): number {
    const last = p.track[p.track.length - 1];
    return last && p.gnd > last.ts ? p.gnd : 0;
  }

  /** des points au sol (privés) reçus à ces heures : le premier après ses points publics dit qu'il vient de poser. Les
   *  abonnés l'apprennent tout de suite, sans position : sans cela ils ne voient qu'un pilote qui se tait */
  ground(pid: number, ts: number[]) {
    const p = this.pilots.get(pid), last = p?.track[p.track.length - 1];
    if (!p || !last || p.gnd > last.ts) return;
    const t = Math.min(...ts.filter(x => x > last.ts));
    if (!Number.isFinite(t)) return;
    p.gnd = t;
    this.notes.push({ at: this.seq, pid, gnd: true });
    if (this.notes.length > 2000) this.notes.splice(0, 1000);
  }

  removePilot(pid: number) {
    if (this.pilots.delete(pid)) this.tombs.push({ at: this.seq, pid });
  }

  /** points enregistrés (dans l'ordre de leur numéro) */
  add(pid: number, fixes: Fix[]) {
    const p = this.pilots.get(pid);
    if (!p || !fixes.length) return;
    for (const f of fixes) {
      this.journal.push(f);
      if (f.seq > this.seq) this.seq = f.seq;
      const t: Fix[] = p.track;
      if (!t.length || f.ts > t[t.length - 1].ts) t.push(f);
      else {
        const i = lowerBound(t, 0, f.ts, byTs);
        if (t[i]?.ts !== f.ts) t.splice(i, 0, f);
      }
    }
    if (this.journal.length - this.head > this.maxJournal) this.dropJournal(this.journal.length - this.head - this.maxJournal);
  }

  /** points rechargés au démarrage : dans les traces, pas dans le journal (les curseurs d'avant ne reprennent pas) */
  load(fixes: Fix[]) {
    for (const f of fixes) {
      const p = this.pilots.get(f.pid);
      if (p) p.track.push(f);
    }
    for (const p of this.pilots.values()) p.track.sort((a, b) => a.ts - b.ts);
  }

  private dropJournal(n: number) {
    this.head += n;
    this.floor = Math.max(this.floor, this.journal[this.head - 1].seq);
    if (this.head > 50_000 && this.head > this.journal.length / 2) { this.journal = this.journal.slice(this.head); this.head = 0; }
  }

  /** oublie ce qui est sorti de la fenêtre */
  trim(nowS: number) {
    const cut = nowS - this.windowS;
    let n = 0;
    while (this.head + n < this.journal.length && this.journal[this.head + n].rx < cut) n++;
    if (n) this.dropJournal(n);
    for (const p of this.pilots.values()) {
      if (p.track.length && p.track[0].ts < cut) p.track.splice(0, lowerBound(p.track, 0, cut, byTs));
    }
    // un abonné qui reprend après un retrait plus vieux que la fenêtre repart de zéro (floor) : inutile de le garder
    this.tombs = this.tombs.filter(x => x.at > this.floor);
  }

  last(pid: number): Fix | undefined { const t = this.pilots.get(pid)?.track; return t?.[t.length - 1]; }

  /** la trace des `trailS` dernières secondes, au moins le dernier point */
  trail(p: LivePilot, nowS: number, trailS: number): Fix[] {
    const t = p.track;
    if (!t.length) return [];
    const i = lowerBound(t, 0, nowS - trailS, byTs);
    return i < t.length ? t.slice(i) : [t[t.length - 1]];
  }

  /** les points de numéro > since, par pilote (voir sinceCache) ; à ne pas modifier : partagés entre abonnés */
  private after(since: number) {
    // un point de plus, ou le début du journal oublié : tout est à refaire
    const at = this.journal.length * 4_000_000_000 + this.head;
    if (at !== this.sinceAt) { this.sinceCache.clear(); this.sinceAt = at; }
    let groups = this.sinceCache.get(since);
    if (groups) return groups;
    groups = new Map();
    for (let i = lowerBound(this.journal, this.head, since + 1, bySeq); i < this.journal.length; i++) {
      const f = this.journal[i];
      const g = groups.get(f.pid);
      if (g) g.fixes.push(f); else groups.set(f.pid, { fixes: [f], wired: [] });
    }
    for (const g of groups.values()) g.wired = g.fixes.sort((a, b) => a.ts - b.ts).map(wire);
    if (this.sinceCache.size > 64) this.sinceCache.clear();
    this.sinceCache.set(since, groups);
    return groups;
  }

  /** le curseur peut reprendre (sinon : image complète) */
  resumable(since: number) { return since >= this.floor && since <= this.seq; }

  /** l'abonné avait déjà ce pilote au moment du curseur : son dernier point d'alors était dans la boîte */
  private hadAt(p: LivePilot, since: number, sub: SubState, nowS: number): boolean {
    for (let i = p.track.length - 1; i >= 0; i--) {
      const f = p.track[i];
      if (f.seq <= since) return nowS - f.ts <= sub.maxAgeS && inBox(sub.bbox, f.lat, f.lon);
    }
    return false;
  }

  /**
   * ce que l'abonné doit recevoir maintenant ; avance son curseur.
   *   snapshot : aussi les pilotes de la boîte qu'il ne suit pas encore (abonnement, changement de zone)
   *   infer    : reprise sans état (HTTP, reconnexion) : les pilotes qu'il avait au curseur sont déduits
   */
  collect(sub: SubState, nowS: number, opts: { snapshot?: boolean; infer?: boolean } = {}): Update {
    const out = new Map<number, PilotUpdate>();
    const since = sub.cursor;
    const visible = (p: LivePilot) => sub.admin || !p.blocked;
    const fresh = (f: Fix | undefined) => !!f && nowS - f.ts <= sub.maxAgeS;
    const trailOf = (p: LivePilot) => {
      const t = this.trail(p, nowS, sub.trailS), last = t[t.length - 1];
      sub.sent?.delete(p.pid);
      out.set(p.pid, { id: String(p.pid), pts: thinned(sub, p.pid, t.map(wire), Math.max(sub.bbox && !sub.full ? TRAIL_GAP : 0, last ? thinGap(sub, last.lat, last.lon) : 0)), trail: true });
      sub.known.set(p.pid, -1);
    };

    // 0. les MAX_PILOTS qu'il reçoit : SOS, amis, puis les plus proches. Un pilote qui n'en est plus n'est plus suivi
    //    (comme sorti de la zone : sa trace reviendra s'il en refait partie) ; un nouveau reçoit sa trace (2.). Revus
    //    aussitôt pour un SOS qui n'en est pas
    let added: Set<number> | null = null;
    const sosOut = () => this.notes.some(n => n.at >= since && !n.gnd && !sub.picked!.pids.has(n.pid) && this.pilots.get(n.pid)?.profile.status?.state === 'sos');
    if (!sub.full && (!sub.picked || nowS - sub.picked.at >= PICK_EVERY || sosOut())) {
      const was = sub.picked?.pids, cands: { pid: number; rank: number }[] = [];
      for (const p of this.pilots.values()) {
        if (!visible(p)) continue;
        const last = p.track[p.track.length - 1], s = p.profile.status, sos = s?.state === 'sos';
        const lat = sos ? s.lat ?? last?.lat : last?.lat, lon = sos ? s.lon ?? last?.lon : last?.lon;
        if (lat === undefined || lon === undefined || lat === null || lon === null || !inBox(sub.bbox, lat, lon) || (!sos && !fresh(last))) continue;
        const far = sub.bbox ? kmFromCentre(sub.bbox, lat, lon) : last ? nowS - last.ts : 0;
        cands.push({ pid: p.pid, rank: (sos ? 0 : sub.friends?.has(p.pid) ? 1 : 2) * 1e9 + far * (was?.has(p.pid) ? PICK_KEEP : 1) });
      }
      const pids = new Set(cands.sort((a, b) => a.rank - b.rank).slice(0, MAX_PILOTS).map(c => c.pid));
      for (const c of cands) if (!pids.has(c.pid) && sub.known.has(c.pid)) { sub.known.delete(c.pid); sub.sent?.delete(c.pid); }
      added = new Set([...pids].filter(pid => !was?.has(pid)));
      sub.picked = { at: nowS, pids };
    }
    const picked = (pid: number) => !sub.picked || sub.picked.pids.has(pid);
    /** reçu, ou il reste de la place : un pilote qui arrive entre deux choix entre aussitôt */
    const room = (pid: number) => {
      if (picked(pid)) return true;
      if (sub.picked!.pids.size >= MAX_PILOTS) return false;
      sub.picked!.pids.add(pid);
      return true;
    };

    // 1. ce qui est arrivé depuis le curseur, pilote par pilote
    for (const [pid, { wired }] of this.after(since)) {
      const p = this.pilots.get(pid);
      if (!p || !visible(p)) continue;
      const last = p.track[p.track.length - 1];
      if (!last) continue;
      const inside = inBox(sub.bbox, last.lat, last.lon) && (fresh(last) ? room(pid) : picked(pid));
      if (!sub.known.has(pid) && opts.infer && picked(pid) && this.hadAt(p, since, sub, nowS)) sub.known.set(pid, -1);
      if (sub.known.has(pid)) {
        // loin : rien cette fois si son dernier point envoyé est trop récent (THIN)
        // le point qui le fait sortir de la zone part toujours : l'abonné voit où il est allé
        const pts = thinned(sub, pid, wired, inside ? thinGap(sub, last.lat, last.lon) : 0);
        if (pts.length) out.set(pid, { id: String(pid), pts });
        // sorti de la zone : plus suivi (sa trace reviendra s'il y rentre)
        if (!inside) { sub.known.delete(pid); sub.sent?.delete(pid); }
      } else if (inside && fresh(last)) trailOf(p);
    }

    // 2. les pilotes de la zone qu'il ne suit pas encore ; un pilote en SOS quel que soit l'âge de son dernier point
    //    (posé, il n'envoie plus rien ; l'alerte dure autant que l'historique), à l'endroit qu'il a déclaré. Une reprise
    //    sans état (HTTP) le redonne tant que son dernier point est trop vieux pour être déduit : quelques octets.
    //    Aussi ceux qui viennent d'entrer dans ses MAX_PILOTS
    if (opts.snapshot || added?.size) {
      const from = opts.snapshot ? this.pilots.values() : [...added!].map(pid => this.pilots.get(pid)).filter(p => !!p);
      for (const p of from) {
        if (sub.known.has(p.pid) || out.has(p.pid) || !visible(p) || !picked(p.pid)) continue;
        const last = p.track[p.track.length - 1], s = p.profile.status;
        if (s?.state === 'sos') {
          const lat = s.lat ?? last?.lat, lon = s.lon ?? last?.lon;
          if (lat === undefined || lon === undefined || !inBox(sub.bbox, lat, lon)) continue;
          if (opts.infer && this.hadAt(p, since, sub, nowS)) { sub.known.set(p.pid, -1); continue; }
          if (last) trailOf(p);
          else { out.set(p.pid, { id: String(p.pid) }); sub.known.set(p.pid, -1); }
          continue;
        }
        if (!fresh(last) || !inBox(sub.bbox, last.lat, last.lon)) continue;
        if (opts.infer && this.hadAt(p, since, sub, nowS)) { sub.known.set(p.pid, -1); continue; }
        trailOf(p);
      }
    }

    // 2 bis. un état changé sans point nouveau : aux abonnés qui suivent le pilote, et à ceux de la zone
    //    « au sol » ne se dit que d'un pilote encore au sol, une fois, et pas à qui n'aurait pas reçu son dernier point
    for (const n of this.notes) {
      const p = this.pilots.get(n.pid);
      if (n.at < since || !p || !visible(p) || out.has(n.pid)) continue;
      const last = p.track[p.track.length - 1], at = last ?? p.profile.status;
      if (n.gnd ? !this.gndOf(p) || sub.gnd?.get(n.pid) === p.gnd || !fresh(last) : sub.known.get(n.pid) === p.pv) continue;
      // reprise sans état : il l'avait déjà, l'état seul suffit (pas toute sa trace à chaque lecture)
      if (!sub.known.has(n.pid) && opts.infer && picked(n.pid) && this.hadAt(p, since, sub, nowS)) sub.known.set(n.pid, -1);
      if (sub.known.has(n.pid)) out.set(n.pid, { id: String(n.pid) });
      else if (at && at.lat !== null && at.lon !== null && inBox(sub.bbox, at.lat, at.lon) && picked(n.pid)) {
        if (last) trailOf(p);
        else { out.set(n.pid, { id: String(n.pid) }); sub.known.set(n.pid, -1); }
      }
    }

    // 3. pilotes retirés
    for (const tb of this.tombs) {
      if (tb.at >= since && sub.known.has(tb.pid)) {
        const p = this.pilots.get(tb.pid);
        if (p && visible(p)) continue;
        sub.known.delete(tb.pid);
        sub.gnd?.delete(tb.pid);
        out.set(tb.pid, { id: String(tb.pid), gone: true });
      }
    }

    // profil : à la première fois et à chaque changement
    for (const [pid, u] of out) {
      const p = this.pilots.get(pid);
      if (!p || u.gone) continue;
      if (sub.known.has(pid) && sub.known.get(pid) !== p.pv) { u.p = p.profile; sub.known.set(pid, p.pv); }
      if (sub.admin && p.blocked) u.blocked = true;
      // dit au sol : avec tout ce qui part de lui tant qu'il y est (un abonné nouveau, un point envoyé en retard)
      const gnd = this.gndOf(p);
      if (gnd) { u.gnd = gnd; (sub.gnd ??= new Map()).set(pid, gnd); }
    }
    // des pilotes suivis disparus depuis longtemps
    if (sub.known.size > 2 * this.pilots.size + 100) for (const pid of sub.known.keys()) if (!this.pilots.has(pid)) sub.known.delete(pid);
    if (sub.sent && sub.sent.size > sub.known.size + 100) for (const pid of sub.sent.keys()) if (!sub.known.has(pid)) sub.sent.delete(pid);

    sub.cursor = this.seq;
    return { seq: this.seq, now: nowS, pilots: [...out.values()] };
  }

  stats() {
    let live = 0, points = 0;
    for (const p of this.pilots.values()) { if (p.track.length) live++; points += p.track.length; }
    return { pilots: this.pilots.size, live, points, journal: this.journal.length - this.head, seq: this.seq };
  }
}
