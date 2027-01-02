// Les NOTAM sur la carte publique (WeSoar, 17/12/2026 : « Notams pas affichées sur le live ? », puis « Oui ») : ceux que
// le relais de /data/notam reçoit de SOFIA (appdata.ts), lus comme l'appli WS Nav les lit, et changés en zones à dessiner.
// Repris de l'appli (changer les deux ensemble) :
//   src/nav/notamGeometry.ts   la forme d'un NOTAM lue dans son texte (polygones, arcs, cercles), sinon le cercle de sa ligne Q)
//   src/nav/notamSchedule.ts   les heures de l'item D) en fenêtres d'activation
//   src/nav/notams.ts          nmsToZones : ceux qui comptent pour un parapente (codes Q R… et W…), pas finis, sous le FL195
//   src/nav/notamLink.ts       les NOTAM d'activation (QR…CA « LF-R221A ACT ») attachés aux zones d'openAIP qu'ils nomment ;
//                              une zone « activée par NOTAM » sans NOTAM reçu reste montrée grisée, « activation non confirmée »
//                              (l'appli depuis le 26/12/2026 : cachée, un NOTAM manquant passerait inaperçu)
// La réponse dit aussi ce qui manque (WeSoar, 30/12/2026 : « préciser […] si certaines zones ne sont pas affichées /
// disponibles / chargées ») : les endroits sans réponse de SOFIA, les NOTAM sans forme lisible, avec leur texte.
// Points [lon, lat] comme openair.ts ; heures en secondes UTC comme les fenêtres `act` des espaces aériens.
// NOTAM : SOFIA-Briefing, DGAC / SIA, Licence Ouverte 2.0 (source et date citées sur la carte, texte non modifié).

import { gzipSync } from 'node:zlib';
import { arc, bearing, distance, parseLimit, type Limit } from './openair.ts';

type P = [number, number];
type Rec = Record<string, unknown>;

const NM = 1852, FT = 0.3048, RAD = Math.PI / 180, R_EARTH = 6371008.8;

// ---------------------------------------------------------------- forme (notamGeometry.ts)

const COORD = /(\d{2})(\d{2})(\d{2}(?:\.\d+)?)?\s*([NS])\s*(?:-\s*)?(\d{3})(\d{2})(\d{2}(?:\.\d+)?)?\s*([EW])/g;
const LEN = String.raw`(\d+(?:\.\d+)?)\s*(NM|KM|M)\b`;
const DIR = String.raw`(?:(?:COUNTER|ANTI)[-\s]?)?CLOCKWISE`;
const ARC_WORD = String.raw`(?:${DIR}|ARC(?:US)?|ALONG|BY|FOLLOWING|AN?|THE|OF|CIRCLE|WITH|RAD(?:IUS)?|DIST(?:ANCE)?|AROUND|ABOUT|AND|${LEN})`;
const ARC_WORDS = new RegExp(String.raw`^(?:(?:THEN|THENCE|AND|TO)\s+)?(?=[^]*\bARC)(?:\(?${ARC_WORD}\b\)?[\s,:]*)+?\bCENT(?:RED|ERED|RE)\s+(?:ON|AT)(?:\s+PSN)?\s*:?$`);
const ARC_FREE = new RegExp(String.raw`^(?:(?:THEN|THENCE|AND|TO)\s+)?(?:(?:ALONG|BY|FOLLOWING)\s+)?(?:AN?\s+)?(?:${LEN}\s+RADIUS\s+)?(?:${DIR}\s+ARC(?:US)?|ARC(?:US)?\s+${DIR})\b[A-Z0-9.,:()\s]{0,40}?\bCENT(?:RED|ERED|RE)\s+(?:ON|AT)(?:\s+PSN)?\s*:?$`);
const isArc = (gap: string) => ARC_WORDS.test(gap) || ARC_FREE.test(gap);
const LEN1 = new RegExp(LEN);
const R_BEFORE = new RegExp(String.raw`(?:${LEN}\s+RADIUS|RADIUS\s*(?:OF\s*)?:?\s*${LEN})(?![^]*RADIUS)`);
const R_AFTER = new RegExp(String.raw`${LEN}\s+RADIUS|RADIUS\s*(?:OF\s*)?:?\s*${LEN}`);
const SEP = /^(?:[\s,;\-–./:]|\b(?:TO|THEN|THENCE|AND|BACK|STRAIGHT|LINES?|POINT|OF|ORIGIN|A|THE)\b)*$|\b(?:FOLLOWING|ALONG)\b.*\b(?:BORDER|FRONTIER|FRONTIERE|COAST(?:LINE)?)\b.*\bTO\s*:?$/;

const meters = (v: string, u: string) => +v * (u === 'NM' ? NM : u === 'KM' ? 1000 : 1);
const dms = (d: string, m: string, s: string | undefined, h: string) => (+d + +m / 60 + (s ? +s : 0) / 3600) * (h === 'S' || h === 'W' ? -1 : 1);
const circle = (c: P, r: number) => arc(c, r, 0, 360, true);

/** le point à la fraction f du grand cercle de a à b, distants de d (rad) */
function along(a: P, b: P, d: number, f: number): P {
  const p1 = a[1] * RAD, l1 = a[0] * RAD, p2 = b[1] * RAD, l2 = b[0] * RAD;
  const s = Math.sin(d), ka = Math.sin((1 - f) * d) / s, kb = Math.sin(f * d) / s;
  const x = ka * Math.cos(p1) * Math.cos(l1) + kb * Math.cos(p2) * Math.cos(l2);
  const y = ka * Math.cos(p1) * Math.sin(l1) + kb * Math.cos(p2) * Math.sin(l2);
  const z = ka * Math.sin(p1) + kb * Math.sin(p2);
  return [Math.atan2(y, x) / RAD, Math.atan2(z, Math.hypot(x, y)) / RAD];
}

/** les côtés en grands cercles, comme l'AIP les trace : un point tous les 10 km au plus sur les longs */
function geodesicEdges(poly: P[], step = 10000): P[] {
  const out: P[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length], len = distance(a, b), k = Math.abs(a[1] - b[1]) < 1e-6 ? 1 : Math.ceil(len / step);
    out.push(a);
    for (let j = 1; j < k; j++) out.push(along(a, b, len / R_EARTH, j / k));
  }
  return out;
}

export function pointInPolygon(p: P, poly: P[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a[1] > p[1]) === (b[1] > p[1])) continue;
    if (p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

/** centre et rayon (NM) de la ligne Q) (« …/000/035/4331N00631E003 ») */
export function qPoint(text: string): { c: P; nm: number } | undefined {
  const m = text.match(/\bQ\)[^\n]*?\/(\d{2})(\d{2})([NS])(\d{3})(\d{2})([EW])(\d{3})\b/);
  return m ? { c: [dms(m[4], m[5], undefined, m[6]), dms(m[1], m[2], undefined, m[3])], nm: +m[7] } : undefined;
}

function qCircle(text: string): { c: P; r: number } | undefined {
  const q = qPoint(text);
  return q && q.nm < 999 ? { c: q.c, r: Math.max(1, q.nm) * NM } : undefined;
}

export interface NotamShape { polys: P[][]; from: 'text' | 'q' }

/** la forme d'un NOTAM lue dans son item E), sinon le cercle de sa ligne Q) */
export function notamShape(text: string): NotamShape | undefined {
  const q = qCircle(text);
  const qShape = q ? { polys: [circle(q.c, q.r)], from: 'q' as const } : undefined;
  const e = (text.match(/\bE\)([^]*?)(?=\b[FG]\)|$)/)?.[1] ?? '').toUpperCase().replace(/\s+/g, ' ');
  if (/TRIGGER NOTAM|INSTEAD OF|\bREPLACE\b[^.]*\bCOORDINATES\b/.test(e)) return qShape;
  const pts = [...e.matchAll(COORD)].map(m => ({
    p: [dms(m[5], m[6], m[7], m[8]), dms(m[1], m[2], m[3], m[4])] as P, at: m.index, end: m.index + m[0].length,
  })).filter(x => Math.abs(x.p[1]) <= 90 && Math.abs(x.p[0]) <= 180);
  if (!pts.length) return qShape;

  const polys: P[][] = [];
  const single: number[] = [];
  let group: number[] = [], ring: P[] = [];
  let pending: { c: P; r?: number; cw?: boolean } | null = null, centre = -1;
  const close = () => {
    const distinct = new Set(ring.map(p => `${p[1].toFixed(5)},${p[0].toFixed(5)}`)).size;
    if (distinct >= 3) {
      const f = ring[0], l = ring[ring.length - 1];
      polys.push(geodesicEdges(distance(f, l) < 1 ? ring : [...ring, f]));
    } else single.push(...group.filter(i => i !== centre));
    group = []; ring = []; pending = null;
  };
  pts.forEach((x, i) => {
    const gap = i ? e.slice(pts[i - 1].end, x.at).replace(/^[\s,;\-–]+|[\s,;\-–]+$/g, '') : '';
    if (group.length && !pending && isArc(gap)) {
      const l = gap.match(LEN1);
      pending = { c: x.p, r: l ? meters(l[1], l[2]) : undefined, cw: /CLOCKWISE/.test(gap) ? !/COUNTER|ANTI/.test(gap) : undefined };
      centre = i;
      return;
    }
    if (group.length && SEP.test(gap)) {
      if (pending) {
        const last = ring[ring.length - 1], { c } = pending, a1 = bearing(c, last), a2 = bearing(c, x.p);
        const cw = pending.cw ?? (a2 - a1 + 360) % 360 <= 180;
        ring.push(...arc(c, pending.r ?? distance(c, last), a1, a2, cw).slice(1, -1));
        pending = null;
      }
      group.push(i); ring.push(x.p);
      return;
    }
    if (group.length) close();
    group = [i]; ring = [x.p];
  });
  if (group.length) close();

  const bare: P[] = [];
  for (const i of single) {
    const x = pts[i];
    if (polys.some(p => pointInPolygon(x.p, p))) continue;
    const before = e.slice(i ? pts[i - 1].end : 0, x.at), after = e.slice(x.end, i + 1 < pts.length ? pts[i + 1].at : undefined);
    const b = before.slice(-80).match(R_BEFORE), f = /\bARC(?:US)?\b/.test(after.slice(0, 80)) ? null : after.slice(0, 80).match(R_AFTER);
    const m = b && f ? (before.length - before.lastIndexOf(b[0]) <= after.indexOf(f[0]) ? b : f) : b ?? f;
    if (!m) { bare.push(x.p); continue; }
    const r = m[1] ? meters(m[1], m[2]) : meters(m[3], m[4]);
    if (r <= 100e3) polys.push(circle(x.p, r));
  }
  if (bare.length >= 3 && qShape) polys.push(...qShape.polys);
  else if (q && q.r <= 100e3) for (const p of bare) if (!polys.some(poly => pointInPolygon(p, poly))) polys.push(circle(p, q.r));
  return polys.length ? { polys, from: qShape && bare.length >= 3 && polys.length === 1 ? 'q' : 'text' } : qShape;
}

// ---------------------------------------------------------------- heures (notamSchedule.ts), en ms

const DAY = 86400e3;
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const WEEK = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const TERM = String.raw`(\d{4}|SR|SS)(?:\s*(PLUS|MINUS)\s*(\d+))?`;
const RANGE = new RegExp(`^${TERM}\\s*-\\s*${TERM}(?=\\s|$)`);
const WD = '(?:MON|TUE|WED|THU|FRI|SAT|SUN)';
const EXC_ITEM = String.raw`(?:${WD}(?:-${WD})?|HOL)(?!\s*(?:\d{4}|SR|SS|H24))`;
const EXC = new RegExp(String.raw`\bEXC\s+(${EXC_ITEM}(?:(?:\s*,\s*|\s+AND\s+|\s+)${EXC_ITEM})*)`, 'g');
type Term = [string, string | undefined, string | undefined];

/** hauteur du soleil (degrés), algorithme simplifié de l'Astronomical Almanac (src/core/sun.ts de l'appli) */
function sunElevation(t: number, lat: number, lon: number): number {
  const n = t / 86400000 + 2440587.5 - 2451545.0;
  const L = (280.46 + 0.9856474 * n) % 360;
  const g = ((357.528 + 0.9856003 * n) % 360) * RAD;
  const lam = (L + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD;
  const eps = (23.439 - 0.0000004 * n) * RAD;
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lam), Math.cos(lam));
  const dec = Math.asin(Math.sin(eps) * Math.sin(lam));
  const gmst = (((18.697374558 + 24.06570982441908 * n) % 24) + 24) % 24;
  const ha = (gmst * 15 + lon) * RAD - ra, la = lat * RAD;
  return Math.asin(Math.sin(la) * Math.sin(dec) + Math.cos(la) * Math.cos(dec) * Math.cos(ha)) / RAD;
}
/** lever (dir −1) ou coucher (dir 1) du jour UTC de `day`, ms ; NaN en jour ou nuit polaire */
function sunCross(day: number, lat: number, lon: number, dir: 1 | -1): number {
  const d = new Date(day), noon = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 12) - (lon / 15) * 3600000;
  const el = (t: number) => sunElevation(t, lat, lon) + 0.833;
  let a = noon, b = noon;
  for (let k = 1; k <= 96; k++) { b = noon + dir * k * 600000; if (el(b) < 0) break; a = b; }
  if (el(b) >= 0 || el(a) < 0) return NaN;
  for (let i = 0; i < 30; i++) { const m = (a + b) / 2; if (el(m) >= 0) a = m; else b = m; }
  return (a + b) / 2;
}

export const itemD = (text?: string) => text?.match(/\bD\)([^]*?)(?=\b[E-G]\)|$)/)?.[1].replace(/\s+/g, ' ').trim() || undefined;

/** l'item D) en fenêtres [début, fin] (ms) ; undefined : pas compris, toute la période B)–C) compte */
export function notamSchedule(d: string, from: number, to: number, lat: number, lon: number): [number, number][] | undefined {
  if (!Number.isFinite(to) || to - from > 400 * DAY) return undefined;
  const out: [number, number][] = [];
  let month: number | undefined;
  const exc = new Set<number>();
  const src = d.toUpperCase().replace(EXC, (_, list: string) => {
    for (const m of list.matchAll(/(MON|TUE|WED|THU|FRI|SAT|SUN)(?:-(MON|TUE|WED|THU|FRI|SAT|SUN))?/g))
      for (let k = WEEK.indexOf(m[1]), b = WEEK.indexOf(m[2] ?? m[1]); ; k = (k + 1) % 7) { exc.add(k); if (k === b) break; }
    return ' ';
  });
  if (/\bEXC\b/.test(src)) return undefined;
  const at = (day: number, [t, sign, min]: Term, end: boolean) => {
    const off = (sign === 'MINUS' ? -1 : 1) * (min ? +min : 0) * 60e3;
    if (t === 'SR') return sunCross(day, lat, lon, -1) + off;
    if (t === 'SS') return sunCross(day, lat, lon, 1) + off;
    return day + (end && t === '2359' ? DAY : (+t.slice(0, 2) * 60 + +t.slice(2)) * 60e3);
  };
  const flush = (nums: [number | undefined, number][], wdays: number[], times: [Term, Term][]) => {
    if (!times.length) return !nums.length && !wdays.length;
    let n = 0;
    for (let day = Math.floor(from / DAY) * DAY; day <= to; day += DAY) {
      const dt = new Date(day);
      const hit = !nums.length && !wdays.length
        || nums.some(([mo, k]) => k === dt.getUTCDate() && (mo === undefined || mo === dt.getUTCMonth()))
        || wdays.includes(dt.getUTCDay());
      if (!hit || exc.has(dt.getUTCDay())) continue;
      for (const [a, b] of times) {
        const s = at(day, a, false), e0 = at(day, b, true);
        if (!Number.isFinite(s) || !Number.isFinite(e0)) return false;
        const e = e0 <= s ? e0 + DAY : e0;
        const cs = Math.max(s, from), ce = Math.min(e, to);
        if (ce > cs) { out.push([cs, ce]); n++; }
      }
    }
    return n > 0;
  };
  for (const group of src.split(',')) {
    let g = group.trim(), nums: [number | undefined, number][] = [], wdays: number[] = [], times: [Term, Term][] = [];
    while (g) {
      let m: RegExpMatchArray | null;
      const isDate = /^(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC|MON|TUE|WED|THU|FRI|SAT|SUN|\d{2})(?=[\s-]|$)/.test(g);
      if (isDate && times.length) { if (!flush(nums, wdays, times)) return undefined; nums = []; wdays = []; times = []; }
      if ((m = g.match(/^(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)(?=\s|$)/))) month = MONTHS.indexOf(m[1]);
      else if ((m = g.match(/^(\d{2})(?:-(\d{2}))?(?=\s|$)/))) {
        const a = +m[1], b = m[2] ? +m[2] : a;
        if (a < 1 || a > 31 || b < 1 || b > 31) return undefined;
        let mo = month;
        for (let k = a; ; k = k % 31 + 1) {
          if (k === 1 && k !== a && mo !== undefined) mo = (mo + 1) % 12;
          nums.push([mo, k]); if (k === b) break;
        }
        month = mo;
      } else if ((m = g.match(/^(MON|TUE|WED|THU|FRI|SAT|SUN)(?:-(MON|TUE|WED|THU|FRI|SAT|SUN))?(?=\s|$)/))) {
        const a = WEEK.indexOf(m[1]), b = WEEK.indexOf(m[2] ?? m[1]);
        for (let k = a; ; k = (k + 1) % 7) { wdays.push(k); if (k === b) break; }
      } else if ((m = g.match(/^DAILY(?=\s|$)/))) { /* tous les jours */ }
      else if ((m = g.match(/^H24(?=\s|$)/))) times.push([['0000', undefined, undefined], ['2359', undefined, undefined]]);
      else if ((m = g.match(RANGE))) times.push([[m[1], m[2], m[3]], [m[4], m[5], m[6]]]);
      else return undefined;
      g = g.slice(m[0].length).trim();
    }
    if (!flush(nums, wdays, times)) return undefined;
  }
  if (!out.length) return undefined;
  return union(out);
}

function union(w: [number, number][]): [number, number][] {
  const s = [...w].sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const [a, b] of s) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b); else out.push([a, b]);
  }
  return out;
}

// ---------------------------------------------------------------- les NOTAM en zones (notams.ts nmsToZones)

/** une zone de NOTAM à dessiner ; heures en s */
export interface NotamZone {
  key: string; number: string; code: string; type: 'P' | 'Q' | 'R';
  lower: Limit; upper: Limit; ring: P[]; bbox: [number, number, number, number];
  act: [number, number][]; text: string;
  /** le cercle de la ligne Q) seulement, la forme n'étant pas dans le texte */
  circle: boolean;
  /** drones, aéromodélisme : pour information */
  info: boolean;
}
/** un NOTAM sans forme lisible (cercle Q) trop grand, déclencheur d'un SUP AIP) : il peut encore activer une zone d'openAIP */
export interface TextNotam { key: string; number: string; text: string; act: [number, number][]; at: { c: P; nm: number } | null }

const INFO_W = /^QW(U|Z)/;
const MAX_Q_CIRCLE_NM = 30;
const TRIGGER = /^Q[A-Z]{2}TT/;
const FL195 = 195 * 100 * FT;
const str = (v: unknown) => (v === undefined || v === null ? '' : String(v));

/** items F) / G), sinon les niveaux de la ligne Q) */
function limits(text: string, minFl: string, maxFl: string): [Limit, Limit] {
  const f = text.match(/\bF\)\s*([^\r\n]*?)\s*(?=\bG\)|[\r\n]|$)/)?.[1], g = text.match(/\bG\)\s*([^\r\n]*)/)?.[1];
  const clean = (s: string) => s.replace(/[()]/g, '').trim();
  const fl = (v: string, dflt: number): Limit => {
    const x = v === '' || isNaN(+v) ? dflt : +v;
    return x >= 999 ? { text: 'UNL', m: null, ref: 'UNL' } : x === 0 ? { text: 'GND', m: 0, ref: 'GND' } : { text: `FL${x}`, m: Math.round(x * 100 * FT), ref: 'STD' };
  };
  return [f ? parseLimit(clean(f)) : fl(minFl, 0), g ? parseLimit(clean(g)) : fl(maxFl, 999)];
}

const typeOf = (q: string): 'P' | 'Q' | 'R' => (/^QRP/.test(q) ? 'P' : /^QRD/.test(q) ? 'Q' : /^QR/.test(q) ? 'R' : 'Q');

/** les NOTAM au format NMS (réponse du relais) → zones à dessiner et NOTAM sans forme ; ceux qui sont finis sont laissés */
export function nmsToZones(items: unknown[], now = Date.now()): { zones: NotamZone[]; texts: TextNotam[]; bad: number } {
  const zones: NotamZone[] = [], texts: TextNotam[] = [], seen = new Set<string>();
  let bad = 0;
  for (const it of items) {
    try {
      const c = (((it as Rec)?.properties as Rec)?.coreNOTAMData ?? {}) as Rec;
      const n = (c.notam ?? {}) as Rec;
      const code = str(n.selectionCode);
      if (!/^Q[RW]/.test(code)) continue;
      const key = str(n.id) || `${str(n.number)}|${str(n.location || n.affectedFir).slice(0, 2).toUpperCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const text = str(((c.notamTranslation as Rec[] | undefined)?.find(t => t?.type === 'ICAO'))?.formattedText ?? n.text);
      const end = str(n.effectiveEnd) === 'PERM' ? Infinity : Date.parse(str(n.effectiveEnd).replace(/\s*EST$/i, ''));
      const from = Date.parse(str(n.effectiveStart)), to = Number.isNaN(end) ? Infinity : end;
      if (!Number.isFinite(from) || to <= now) continue;
      const [lower, upper] = limits(text, str(n.minimumFl), str(n.maximumFl));
      if (lower.m !== null && lower.ref !== 'GND' && lower.ref !== 'AGL' && lower.m > FL195) continue;
      const shape = notamShape(text), q = qPoint(text), d = itemD(text);
      const vague = shape?.from === 'q' && (TRIGGER.test(code) || (q?.nm ?? Infinity) > MAX_Q_CIRCLE_NM);
      const s = (w: [number, number][]) => w.map(([a, b]) => [Math.floor(a / 1000), Number.isFinite(b) ? Math.ceil(b / 1000) : 4102444800] as [number, number]);
      if (!shape || vague) {
        texts.push({ key, number: str(n.number), text, at: q ?? null, act: s((d && q && notamSchedule(d, from, to, q.c[1], q.c[0])) || [[from, to]]) });
        continue;
      }
      const all = shape.polys.flat(), lats = all.map(p => p[1]), lons = all.map(p => p[0]);
      const cLat = (Math.min(...lats) + Math.max(...lats)) / 2, cLon = (Math.min(...lons) + Math.max(...lons)) / 2;
      const act = s((d && notamSchedule(d, from, to, cLat, cLon)) || [[from, to]]);
      shape.polys.forEach((poly, i) => {
        const ring = poly.map(([lo, la]) => [Math.round(lo * 1e5) / 1e5, Math.round(la * 1e5) / 1e5] as P);
        const f = ring[0], l = ring[ring.length - 1];
        if (f[0] !== l[0] || f[1] !== l[1]) ring.push([f[0], f[1]]);
        const la = ring.map(p => p[1]), lo = ring.map(p => p[0]);
        zones.push({
          key: shape.polys.length > 1 ? `${key}#${i}` : key, number: str(n.number), code, type: typeOf(code), lower, upper, ring,
          bbox: [Math.min(...lo), Math.min(...la), Math.max(...lo), Math.max(...la)], act, text,
          circle: shape.from === 'q', info: INFO_W.test(code),
        });
      });
    } catch (e) { bad++; console.error('[NOTAM] illisible :', (e as Error).message); }
  }
  return { zones, texts, bad };
}

// ---------------------------------------------------------------- activations (notamLink.ts)

const ID = /\b(L[A-Z]|E[A-Z])\s?-?\s?([RDP])\s?(\d{1,4})((?:\s?[A-Z]\d?)?)(?![A-Z0-9])/;
const ID_LIST = /\b(L[A-Z]|E[A-Z])\s?-?\s?([RDP])\s?(\d{1,4})((?:\s?[A-Z]\d?(?:\s*(?:\/|,|AND|ET|&)\s*[A-Z]\d?)*)?)(?![A-Z0-9])/g;
/** « LF-R221A ROCHILLES (NOTAM) », « LF-R60 BEAUCE (NOTAM MON-FRI) » */
const BY_NOTAM_NAME = /NOTAM/i;
const ACTIVATION = /\bQ\)\s*[A-Z]{4}\/QR[RDPT]CA\//;
/** les types d'openAIP des zones réglementées, dangereuses, interdites */
const RQP = new Set(['R', 'P', 'Q', 'D', 'RESTRICTED', 'DANGER', 'PROHIBITED']);

export function zoneRef(name: string): string {
  const m = name.toUpperCase().match(ID);
  return m ? `${m[1]}${m[2]}${+m[3]}${m[4].replace(/\s/g, '')}` : '';
}

export function notamRefs(text: string): string[] {
  const e = (text.match(/\bE\)([^]*?)(?=\b[FG]\)|$)/)?.[1] ?? '').toUpperCase();
  const out = new Set<string>();
  for (const m of e.matchAll(ID_LIST)) {
    const base = `${m[1]}${m[2]}${+m[3]}`;
    const sufs = m[4].split(/\s*(?:\/|,|AND|ET|&)\s*/).map(s => s.trim()).filter(Boolean);
    if (!sufs.length) out.add(base);
    for (const s of sufs) out.add(base + s);
  }
  return [...out];
}

const names = (ref: string, zone: string) => zone === ref || (zone.startsWith(ref) && /^[A-Z]/.test(zone.slice(ref.length)));

/** une zone d'openAIP telle que le serveur la garde (airspaces.ts) : sa clé `k`, son nom, son type, « par NOTAM », ses fenêtres */
export interface LinkZone { k: string; name: string; type: string; notam: boolean; act: [number, number][]; bbox: [number, number, number, number]; lower?: Limit; upper?: Limit }
/** ce que les NOTAM changent à une zone d'openAIP : ses fenêtres, surveillée (active seulement pendant ses NOTAM), les NOTAM */
export interface ZoneChange { act: [number, number][]; watch: boolean; notams: string[] }

/**
 * Les NOTAM d'activation attachés aux zones d'openAIP qu'ils nomment. `covered(p)` : les NOTAM de cet endroit sont
 * arrivés (une zone « par NOTAM » y est surveillée). Rend les zones changées par leur clé et les clés des NOTAM à ne
 * plus montrer seuls, cercles Q) ou textes (toutes les zones qu'ils nomment ont été trouvées).
 */
export function linkActivations(zones: LinkZone[], notams: NotamZone[], texts: TextNotam[], covered: (p: P) => boolean): { changes: Map<string, ZoneChange>; dropped: Set<string> } {
  const keyed = new Map<LinkZone, string>();
  for (const z of zones) { const k = RQP.has(z.type) ? zoneRef(z.name) : ''; if (k) keyed.set(z, k); }
  const tied = new Map<LinkZone, (NotamZone | TextNotam)[]>();
  const dropped = new Set<string>();
  for (const n of [...notams, ...texts]) {
    if (!n.text || !ACTIVATION.test(n.text)) continue;
    const refs = notamRefs(n.text);
    if (!refs.length) continue;
    let every = true;
    for (const r of refs) {
      let found = false;
      for (const [z, k] of keyed) if (names(r, k)) { found = true; tied.set(z, [...(tied.get(z) ?? []), n]); }
      every &&= found;
    }
    if (every && (!('circle' in n) || n.circle)) dropped.add(n.key);
  }
  const changes = new Map<string, ZoneChange>();
  for (const z of zones) {
    const ns = tied.get(z) ?? [];
    const watch = RQP.has(z.type) && (z.notam || BY_NOTAM_NAME.test(z.name)) && covered([(z.bbox[0] + z.bbox[2]) / 2, (z.bbox[1] + z.bbox[3]) / 2]);
    if (!ns.length && !watch) continue;
    const w = ns.flatMap(n => n.act);
    // une zone toujours active (sans fenêtres, pas « par NOTAM ») le reste : rien à changer
    if (!watch && !z.act.length) continue;
    const act = z.act.length ? union([...z.act, ...w]) : union(w);
    const numbers = [...new Set(ns.map(n => n.number).filter(Boolean))];
    changes.set(z.k, { act, watch, notams: numbers });
  }
  return { changes, dropped };
}

// ---------------------------------------------------------------- NOTAM sans coordonnées, zone pourtant dessinée

/** « LF-R71 A B C D E » : une liste de lettres aussi sans virgules */
const REF_LETTERS = /\b(L[A-Z]|E[A-Z])\s?-?\s?([RDP])\s?(\d{1,4})((?:\s*(?:\/|,|&|\bAND\b|\bET\b)?\s*[A-Z]\d?(?![A-Z0-9]))*)(?![A-Z0-9])/g;
/** une zone temporaire d'openAIP, et les parties d'un même nom (« MAGNAC ALPHA », « BERGEROL B1 », « AUBIAT-SARDON 2 ») */
const TEMPO = /^Z[RID]T\s+(.+)$/, PART = /\s(?:ALPHA|BRAVO|CHARLIE|DELTA|ECHO|FOXTROT|[A-Z]?\d{1,2}|[A-Z])$/;
const NUMBERS = ['ZERO', 'ONE', 'TWO', 'THREE', 'FOUR', 'FIVE', 'SIX', 'SEVEN', 'EIGHT', 'NINE', 'TEN'];
/** lettres et chiffres, le reste en espaces ; une apostrophe reste (elle entoure les noms) */
const flat = (s: string) => s.toUpperCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/[^A-Z0-9']+/g, ' ').trim();
/** fin annoncée et fin d'openAIP : l'une en heure locale, l'autre en UTC, à un jour près (s) */
const SAME_END_S = 36 * 3600;

/**
 * Un NOTAM sans coordonnées (l'annonce d'un SUP AIP, « LF-R71 A B C… ») peut parler de zones qu'openAIP a et que la
 * carte dessine (WeSoar, 02/01/2027 : « certaines semblent avoir un tracé pourtant ? »). Rend leurs noms, trouvés par :
 *  - la référence écrite (LF-R71A) ;
 *  - le nom de la zone temporaire écrit (« 'ZRT COL DU LAUTARET' », « CALLED 'LES AIRES' ») ;
 *  - l'endroit, les limites et le nombre annoncé, tous les trois, avec la même fin ou un mot du nom (« ONE ZRT […] IN
 *    AUBENAS ») ou exactement les mêmes limites, pas depuis le sol. Une seule condition manque : rien n'est affirmé.
 * part : le NOTAM annonce d'autres zones, qui n'ont pas été trouvées.
 */
export function drawnFor(n: TextNotam, zones: LinkZone[]): { on: string[]; part: boolean } {
  const e = (n.text.match(/\bE\)([^]*?)(?=\n\s*[FG]\)|$)/)?.[1] ?? '').toUpperCase(), words = flat(e);
  const near = zones.filter(z => !n.at || Math.hypot(Math.max(z.bbox[0] - n.at.c[0], 0, n.at.c[0] - z.bbox[2]) * 111195 * Math.cos(n.at.c[1] * RAD), Math.max(z.bbox[1] - n.at.c[1], 0, n.at.c[1] - z.bbox[3]) * 111195) <= (n.at.nm + 1) * NM);
  const list = (zs: LinkZone[], part: boolean) => ({ on: [...new Set(zs.map(z => z.name))].sort(), part });
  if (!/TEMPORARY|\bZ[RID]T\b/.test(e)) {
    const refs = [...e.matchAll(REF_LETTERS)].flatMap(m => { const b = `${m[1]}${m[2]}${+m[3]}`, s = m[4].match(/\b[A-Z]\d?\b/g); return s ? s.map(x => b + x) : [b]; });
    const keyed = near.filter(z => RQP.has(z.type)).map(z => ({ z, k: zoneRef(z.name) })).filter(x => x.k);
    const found = refs.map(r => keyed.filter(x => names(r, x.k)).map(x => x.z));
    return list(found.flat(), found.some(f => !f.length));
  }
  if (!n.at) return { on: [], part: false };
  const said = /\b(?:CREATION|EXTENSION) OF (\d+|AN?|[A-Z]+)\b/.exec(words)?.[1] ?? '';
  const count = /^\d+$/.test(said) ? +said : /^AN?$/.test(said) ? 1 : NUMBERS.indexOf(said);
  const tempo = near.flatMap(z => { const name = TEMPO.exec(flat(z.name))?.[1]; return name && (!z.act.length || z.act.some(a => n.act.some(b => a[0] < b[1] && a[1] > b[0]))) ? [{ z, name }] : []; });
  const written = (s: string) => s.length >= 4 && new RegExp(`(?:Z[RID]T '?|')${s}(?![A-Z0-9])`).test(words);
  const byName = tempo.filter(({ name }) => written(name) || written(name.replace(PART, '')));
  if (byName.length) return list(byName.map(x => x.z), byName.length < count);
  if (count < 1) return { on: [], part: false };
  const [lo, up] = limits(n.text, '', ''), end = Math.max(...n.act.map(a => a[1]));
  const at = n.at;
  const same = (a: Limit, b: Limit) => a.ref === b.ref && Math.abs((a.m ?? Infinity) - (b.m ?? Infinity)) <= 1;
  const here = tempo.filter(({ z, name }) => z.lower && z.upper && distance(at.c, [(z.bbox[0] + z.bbox[2]) / 2, (z.bbox[1] + z.bbox[3]) / 2]) <= (at.nm + 1) * NM
    && z.upper.ref === up.ref && (z.upper.m ?? Infinity) <= (up.m ?? Infinity) + 1 && (z.lower.m ?? 0) >= (lo.m ?? 0) - 1
    && (z.act.some(a => Math.abs(a[1] - end) <= SAME_END_S) || (lo.ref !== 'GND' && same(z.lower, lo) && same(z.upper, up)) || name.split(' ').some(w => w.length >= 5 && words.split(/[ ']/).includes(w))));
  return here.length === count && here.some(({ z }) => same(z.upper!, up)) ? list(here.map(x => x.z), false) : { on: [], part: false };
}

// ---------------------------------------------------------------- la carte publique : GET /api/v1/notams?bbox=

/** les points demandés à SOFIA pour les cartes : une grille de GRID° (centres aux nombres impairs), chacun lu à 100 NM
 *  autour : sa case entière est à moins de COVER_M de lui, la marge que prend l'appli (notams.ts coveredAt) */
export const GRID = 2;
const COVER_M = 160e3;
/** la vue la plus large servie (degrés) et le nombre de points d'une vue au plus */
export const NOTAM_SPAN: [number, number] = [6, 4];
const MAX_POINTS = 6;
/** attente des réponses de SOFIA avant de répondre avec ce qui est déjà là (pending: true, la page redemande) */
const WAIT_MS = 20e3;
/** réponses lues gardées, et réponses aux vues gardées */
const PARSED_MS = 10 * 60e3, ANSWER_MS = 60e3;
/** NOTAM sans tracé envoyés avec leur texte, au plus */
const MAX_TEXTS = 60;
/** fin d'un NOTAM PERM en secondes (2100) */
const PERM_S = 4102444800;

export type NotamSource = (lat: number, lon: number, ip: string) => Promise<{ items: unknown[]; at: number } | null>;
type Box = [number, number, number, number];

/** les points de la grille dont la case touche la vue ; null : vue trop large ou à l'envers */
export function gridPoints(b: Box): [number, number][] | null {
  const [w, s, e, n] = b;
  if (!(e > w && n > s) || e - w > NOTAM_SPAN[0] || n - s > NOTAM_SPAN[1]) return null;
  const out: [number, number][] = [];
  for (let la = Math.floor(s / GRID); la * GRID < n; la++)
    for (let lo = Math.floor(w / GRID); lo * GRID < e; lo++) out.push([lo * GRID + GRID / 2, la * GRID + GRID / 2]);
  return out.length <= MAX_POINTS ? out : null;
}

/** complete : tous les points de la vue ont répondu */
export interface NotamAnswer { json: string; gz: Buffer | null; complete: boolean }

export class NotamMap {
  private parsed = new Map<string, { at: number; t: number; zones: NotamZone[]; texts: TextNotam[]; bad: number }>();
  private answers = new Map<string, { t: number; a: NotamAnswer }>();
  private readonly source: NotamSource;
  private readonly zonesIn: (b: Box) => Promise<{ k: string; name: string; type: string; notam: boolean; act: [number, number][]; bbox: Box; lower?: Limit; upper?: Limit }[]>;
  private readonly now: () => number;
  constructor(source: NotamSource, zonesIn: NotamMap['zonesIn'], now = () => Date.now()) { this.source = source; this.zonesIn = zonesIn; this.now = now; }

  /** les NOTAM d'une vue : leurs zones (GeoJSON) et ce qu'ils changent aux zones d'openAIP de la vue ; null : vue refusée */
  async view(b: Box, ip: string): Promise<NotamAnswer | null> {
    const pts = gridPoints(b);
    if (!pts) return null;
    const t = this.now();
    // une réponse par point, attendue WAIT_MS au plus (SOFIA met quelques secondes ; la demande continue après)
    const got = await Promise.all(pts.map(([lo, la]) => Promise.race([
      this.source(la, lo, ip).catch(() => null),
      new Promise<'late'>(ok => setTimeout(ok, WAIT_MS, 'late').unref?.()),
    ])));
    const pending = got.some(g => g === 'late');
    const cells: { p: [number, number]; at: number; zones: NotamZone[]; texts: TextNotam[]; bad: number }[] = [];
    got.forEach((g, i) => {
      if (!g || g === 'late') return;
      const id = pts[i].join(','), old = this.parsed.get(id);
      let r = old && old.at === g.at && t - old.t < PARSED_MS ? old : null;
      if (!r) { r = { at: g.at, t, ...nmsToZones(g.items, t) }; this.parsed.set(id, r); }
      cells.push({ p: pts[i], at: r.at, zones: r.zones, texts: r.texts, bad: r.bad });
    });
    const key = b.join(',') + '|' + cells.map(c => c.at).join(',') + (pending ? '|p' : '');
    const hit = this.answers.get(key);
    if (hit && t - hit.t < ANSWER_MS) return hit.a;

    // le même NOTAM vient de deux points voisins : une fois
    const seen = new Set<string>(), notams: NotamZone[] = [], texts: TextNotam[] = [];
    for (const c of cells) {
      for (const z of c.zones) if (!seen.has(z.key)) { seen.add(z.key); notams.push(z); }
      for (const x of c.texts) if (!seen.has(x.key)) { seen.add(x.key); texts.push(x); }
    }
    // l'heure de la réponse qui couvre un endroit (la plus récente), 0 : aucune
    const coverAt = (p: [number, number]) => Math.max(0, ...cells.filter(c => distance(c.p, p) < COVER_M).map(c => c.at));
    const zones = cells.length ? await this.zonesIn(b) : [];
    const { changes, dropped } = linkActivations(zones, notams, texts, p => coverAt(p) > 0);
    const nowS = t / 1000;
    const features = notams
      .filter(z => !dropped.has(z.key) && z.act.some(a => a[1] > nowS) && z.bbox[0] <= b[2] && z.bbox[2] >= b[0] && z.bbox[1] <= b[3] && z.bbox[3] >= b[1])
      .map(z => ({
        type: 'Feature', geometry: { type: 'Polygon', coordinates: [z.ring] },
        properties: {
          k: 'n:' + z.key, name: z.number, cls: '', type: z.type, kind: 'r',
          lower: z.lower.text, lowerM: z.lower.m, lowerRef: z.lower.ref, upper: z.upper.text, upperM: z.upper.m, upperRef: z.upper.ref,
          act: z.act.map(a => `${a[0]}/${a[1] >= PERM_S ? PERM_S : a[1]}`).join(','), notam: false,
          // le texte du NOTAM tel que reçu (Licence Ouverte : non modifié), sa date de réponse, cercle approché, pour information
          nt: z.text, nAt: Math.floor(coverAt([(z.bbox[0] + z.bbox[2]) / 2, (z.bbox[1] + z.bbox[3]) / 2]) / 1000), circle: z.circle, info: z.info,
        },
      }));
    // sans tracé : ceux dont le cercle Q) touche la vue, encore à venir ou en cours, pas déjà attachés à leur zone
    const lonM = 111195 * Math.cos(((b[1] + b[3]) / 2) * RAD);
    const near = (a: TextNotam['at']) => !a || Math.hypot(Math.max(b[0] - a.c[0], 0, a.c[0] - b[2]) * lonM, Math.max(b[1] - a.c[1], 0, a.c[1] - b[3]) * 111195) <= a.nm * NM;
    const bare = texts.filter(x => !dropped.has(x.key) && x.act.some(a => a[1] > nowS) && near(x.at)).sort((x, y) => x.act[0][0] - y.act[0][0])
      .map(x => ({ x, ...drawnFor(x, zones) }));
    // sa zone peut être juste à côté de la vue : cherchée à 1° autour, quand la vue ne suffit pas
    if (bare.some(t => !t.on.length || t.part)) {
      const wide = await this.zonesIn([b[0] - 1, b[1] - 1, b[2] + 1, b[3] + 1]).catch(() => []);
      if (wide.length) for (const t of bare) if (!t.on.length || t.part) Object.assign(t, drawnFor(t.x, wide));
    }
    const zoneOut: Record<string, { act: string; watch: boolean; notams: string; at: number }> = {};
    for (const z of zones) {
      const c = changes.get(z.k);
      if (c) zoneOut[z.k] = { act: c.act.map(a => `${a[0]}/${a[1]}`).join(','), watch: c.watch, notams: c.notams.join(' '), at: Math.floor(coverAt([(z.bbox[0] + z.bbox[2]) / 2, (z.bbox[1] + z.bbox[3]) / 2]) / 1000) };
    }
    const json = JSON.stringify({
      type: 'FeatureCollection', source: 'SIA', pending,
      cells: cells.map(c => ({ lon: c.p[0], lat: c.p[1], at: Math.floor(c.at / 1000) })),
      // les cases de la vue sans réponse : [ouest, sud, est, nord] ; bad : NOTAM impossibles à lire
      missing: pts.filter(p => !cells.some(c => c.p === p)).map(([lo, la]) => [lo - GRID / 2, la - GRID / 2, lo + GRID / 2, la + GRID / 2]),
      bad: cells.reduce((n, c) => n + c.bad, 0), textCount: bare.length,
      // at : le cercle Q) [lon, lat, rayon en m], null : pas donné
      // on : les zones d'openAIP qui sont les siennes, déjà sur la carte ; part : il en annonce d'autres, pas trouvées
      texts: bare.slice(0, MAX_TEXTS).map(({ x, on, part }) => ({ name: x.number, text: x.text, at: x.at && [...x.at.c.map(v => Math.round(v * 1e4) / 1e4), Math.round(x.at.nm * NM)], act: x.act.map(a => `${a[0]}/${a[1]}`).join(','), ...(on.length ? { on, part } : {}) })),
      zones: zoneOut, features,
    });
    const a: NotamAnswer = { json, gz: json.length > 1024 ? gzipSync(json, { level: 6 }) : null, complete: cells.length === pts.length };
    this.answers.set(key, { t, a });
    for (const [k, v] of this.answers) if (t - v.t >= ANSWER_MS) this.answers.delete(k);
    for (const [k, v] of this.parsed) if (t - v.t >= 24 * 3600e3) this.parsed.delete(k);
    return a;
  }
}
