// Les données qu'un logiciel de vol lit en plus du direct, servies par ce même serveur (WeSoar, 09/12/2026 : « toutes
// les données reçues par l'appli gérées par le serveur Node.js ») sous /data/ :
//   /data/obstacles/<carré>.json, /data/obstacles/ch/<carré>.json, /data/sites/<carré>.json
//       paquets d'obstacles (OpenStreetMap, et l'OFAC en Suisse) et de sites de vol libre par carré de 1°, avec leur
//       index.json ; déjà compressés (gzip) dans PACKS_DIR, construits le premier lundi du mois par OBSTACLES_BUILD (lancé d'ici)
//   /data/airspace/<pays>_asp_v2.txt
//       copie des espaces aériens d'openAIP, un fichier par pays, chaque pays relu une fois par mois, quelques-uns chaque
//       jour à tour de rôle (CC BY-NC 4.0 plus la permission écrite d'openAIP : jamais vendus seuls)
//   /data/notam?locationLatitude=…&locationLongitude=…[&full=1]      en-tête X-WSNav-Key (NOTAM_KEYS)
//       relais du briefing de zone de SOFIA (DGAC / SIA, Licence Ouverte 2.0), 100 NM autour du point, 48 h, au format
//       NMS de la FAA ; une réponse par quart de degré, gardée une heure
//   /data/zsm      en-tête X-WSNav-Key (ZSM_KEYS)
//       les zones de sensibilité majeure de SpotAiR – FFVL (ZSM_SOURCE), lues une fois par jour au plus
//   /data/status   public
//       l'état de tout cela (dates des données, dernière construction, pays relus, NOTAM, ZSM), lu par la page /etat/
// Repris des relais PHP de nav.wesoar.fr (notam.php, zsm.php, server-lib/wsnav.php) : mêmes réponses, mêmes limites.

import { createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, utimesSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { spawn } from 'node:child_process';
import type { IncomingMessage, ServerResponse } from 'node:http';

export interface AppDataConfig {
  /** dossier des copies et des caches (DATA_DIR/appdata) */
  dir: string;
  /** les paquets en ligne : PACKS_DIR/obstacles, PACKS_DIR/sites ; vide = pas de paquets */
  packsDir: string;
  /** le script qui reconstruit les paquets le premier lundi du mois ; vide = jamais lancé d'ici */
  buildScript: string;
  notamKeys: string[];
  zsmKeys: string[];
  /** l'adresse du fichier OpenAir de SpotAiR ; vide = pas de ZSM */
  zsmSource: string;
  contact: string;
  /** copie d'openAIP : oui / non */
  airspace: boolean;
}

/** les pays dont openAIP exporte les espaces aériens (liste de storage.openaip.net du 12/11/2026, celle de l'appli) */
export const OPENAIP_COUNTRIES = ('AE AF AL AM AO AR AT AU AZ BA BE BF BG BH BJ BN BR BW BY CA CF CG CH CL CM CN CO CR CW CY CZ DE DJ ' +
  'DK DZ EE ES FI FK FO FR GA GB GE GL GQ GR GW GY HK HR HU ID IE IL IM IN IR IS IT JP KE KM KP KZ LA LK LT LU LV LY MA MD MG MK ' +
  'ML MM MN MR MT MU MV MW MX MY MZ NA NC NE NL NO NP NZ OM PF PG PH PK PL PR PT PY QA RE RO RS RU RW SA SC SE SI SK SN SO SS TD ' +
  'TG TH TJ TL TM TN TR US UY UZ VE VU ZA').split(' ');
const OPENAIP = 'https://storage.openaip.net/openaip-system-exports/';
const SOFIA = 'https://sofia-briefing.aviation-civile.gouv.fr';

const H = 3600e3;
// NOTAM (valeurs de notam.php)
const NOTAM_FRESH = H, NOTAM_KEEP = 24 * H, NOTAM_FAIL_PAUSE = 120e3, NOTAM_BREAKER = 2, RADIUS_NM = 100;
const NOTAM_MISS_PER_IP: [number, number] = [40, 300], NOTAM_BUDGET: [number, number] = [120, 1000];
/** nouvelles demandes à SOFIA permises à la carte publique (heure, jour), prises aussi sur NOTAM_BUDGET : les applis en vol passent avant */
const NOTAM_PUBLIC_BUDGET: [number, number] = [40, 300];
// ZSM (valeurs de zsm.php)
const ZSM_FRESH = 24 * H, ZSM_KEEP = 14 * 24 * H, ZSM_BUDGET: [number, number] = [6, 48], ZSM_MAX = 5 << 20;
/** requêtes d'une IP sur /data/notam et /data/zsm, par 10 min */
const RELAY_RATE = 120;
/** paquets demandés par une IP et par minute (une synchro de 600 km en demande ~160 d'un coup) */
const PACK_RATE = 1200;
const DAY = 24 * H;
/** obstacles et espaces aériens relus une fois par mois (WeSoar, 09/12/2026 : « ça sert à rien de les télécharger toutes
 *  les semaines, une fois par mois c'est largement suffisant ») */
export const AIRSPACE_EVERY = 30 * DAY;
/** pays d'openAIP relus par jour : chacun une fois par mois */
const AIR_PER_DAY = Math.ceil(OPENAIP_COUNTRIES.length * DAY / AIRSPACE_EVERY);
/** un pays en échec est réessayé le lendemain ; un pays sans copie, 6 h après */
const AIR_RETRY = 20 * H, AIR_MISSING_RETRY = 6 * H;

// ---------------------------------------------------------------- calendrier

/** le premier lundi d'un mois, à 01:17 UTC (mois hors de 0-11 : l'année d'avant ou d'après) */
const firstMonday = (y: number, m: number) => { const dow = new Date(Date.UTC(y, m, 1)).getUTCDay(); return Date.UTC(y, m, 1 + (8 - dow) % 7, 1, 17); };

/** la construction des paquets : celle qui doit avoir eu lieu (due) et la suivante */
export function buildSlots(now: number): { due: number; next: number } {
  const d = new Date(now), y = d.getUTCFullYear(), m = d.getUTCMonth();
  const cur = firstMonday(y, m);
  return now >= cur ? { due: cur, next: firstMonday(y, m + 1) } : { due: firstMonday(y, m - 1), next: cur };
}

/** la dernière lecture d'un pays d'openAIP : quand, réussie ou non, et la date de sa version (Last-Modified) */
export interface AirCheck { at: number; ok: boolean; version?: number }
export interface AirState { checks: Record<string, AirCheck>; day: string; n: number; last?: { at: number; got: number; same: number; bad: number } }

/** les pays à relire maintenant : tous ceux qui n'ont pas encore de copie, puis, à tour de rôle, les plus anciens
 *  relus il y a un mois ou plus (ou en échec la veille), au plus AIR_PER_DAY par jour */
export function airspaceDue(countries: string[], have: (c: string) => boolean, st: AirState, now: number, perDay = AIR_PER_DAY): string[] {
  const at = (c: string) => st.checks[c]?.at ?? 0;
  const missing = countries.filter(c => !have(c) && now - at(c) >= AIR_MISSING_RETRY);
  const left = perDay - (st.day === new Date(now).toISOString().slice(0, 10) ? st.n : 0);
  const old = countries
    .filter(c => have(c) && now - at(c) >= (st.checks[c] && !st.checks[c].ok ? AIR_RETRY : AIRSPACE_EVERY))
    .sort((a, b) => at(a) - at(b));
  return [...missing, ...old.slice(0, Math.max(0, left))];
}

// ---------------------------------------------------------------- petits outils

class Window {
  private t = 0; private n = new Map<string, number>();
  private ms: number; private max: number;
  constructor(ms: number, max: number) { this.ms = ms; this.max = max; }
  hit(k: string, cost = 1, now = Date.now()): boolean {
    const w = Math.floor(now / this.ms);
    if (w !== this.t) { this.t = w; this.n.clear(); }
    const v = (this.n.get(k) ?? 0) + cost;
    this.n.set(k, v);
    return v <= this.max;
  }
  undo(k: string) { this.n.set(k, Math.max(0, (this.n.get(k) ?? 0) - 1)); }
}

/** compteur par heure et par jour (une IP, ou tout le serveur) : [permis, secondes à attendre] */
class HourDay {
  private h: Window; private d: Window;
  constructor(lim: [number, number]) { this.h = new Window(H, lim[0]); this.d = new Window(24 * H, lim[1]); }
  take(k: string, now = Date.now()): [boolean, number] {
    if (!this.h.hit(k, 1, now)) { this.h.undo(k); return [false, Math.ceil((H - now % H) / 1000)]; }
    if (!this.d.hit(k, 1, now)) { this.d.undo(k); this.h.undo(k); return [false, Math.ceil((24 * H - now % (24 * H)) / 1000)]; }
    return [true, 0];
  }
}

/** disjoncteur d'une source : après `threshold` échecs de suite, laissée tranquille 2 à 5 min */
class Breaker {
  fails = 0; why = ''; at = 0; private until = 0;
  private threshold: number;
  constructor(threshold: number) { this.threshold = threshold; }
  wait(now = Date.now()) { return Math.max(0, Math.ceil((this.until - now) / 1000)); }
  fail(why: string, now = Date.now()) {
    this.fails++; this.why = why.slice(0, 160); this.at = now;
    if (this.fails >= this.threshold) this.until = now + 120e3 + Math.random() * 180e3;
  }
  ok() { this.fails = 0; this.until = 0; this.why = ''; }
}

const keyOk = (keys: string[], given: string | undefined) => {
  if (!given) return false;
  const g = Buffer.from(given);
  let ok = false;
  for (const k of keys) { const b = Buffer.from(k); if (b.length === g.length && timingSafeEqual(b, g)) ok = true; }
  return ok;
};

const age = (f: string, now = Date.now()) => { try { return now - statSync(f).mtimeMs; } catch { return Infinity; } };
const writeWhole = (f: string, data: string | Buffer) => { const t = `${f}.${process.pid}.tmp`; writeFileSync(t, data); renameSync(t, f); };
const acceptsGzip = (req: IncomingMessage) => /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''));

class Reply extends Error {
  status: number; body: unknown; headers: Record<string, string>;
  constructor(status: number, body: unknown, headers: Record<string, string> = {}) { super(String(status)); this.status = status; this.body = body; this.headers = headers; }
}

// ---------------------------------------------------------------- SOFIA → NOTAM au format NMS

/** degrés → « 4545N » / « 00615E » du formulaire de SOFIA */
export function sofiaCoord(v: number, lon: boolean): string {
  const a = Math.abs(v);
  let d = Math.floor(a), m = Math.round((a - d) * 60);
  if (m === 60) { d++; m = 0; }
  return String(d).padStart(lon ? 3 : 2, '0') + String(m).padStart(2, '0') + (lon ? (v < 0 ? 'W' : 'E') : (v < 0 ? 'S' : 'N'));
}

/** « 2026-11-13T08:00:00Z » → « 2611130800 » (items B / C) ; '' : pas une date */
export function icaoTime(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const d = new Date(t), p = (n: number) => String(n).padStart(2, '0');
  return p(d.getUTCFullYear() % 100) + p(d.getUTCMonth() + 1) + p(d.getUTCDate()) + p(d.getUTCHours()) + p(d.getUTCMinutes());
}

type Rec = Record<string, unknown>;
const str = (v: unknown) => (v === undefined || v === null ? '' : String(v));
const int = (v: unknown) => { const n = parseInt(str(v), 10); return Number.isFinite(n) ? n : 0; };
const pad = (n: number, w: number) => String(n).padStart(w, '0');

/** un NOTAM de SOFIA → l'objet NMS que lit l'appli (numéro, code Q, limites, heures, texte OACI) ; null : un qu'elle ne garde pas */
export function sofiaFeature(n: Rec): Rec | null {
  const q = (n.qLine && typeof n.qLine === 'object' ? n.qLine : {}) as Rec;
  const code = 'Q' + str(q.code23) + str(q.code45);
  if (!/^Q(R|W|OB)/.test(code) || n.number === undefined || n.startValidity === undefined) return null;
  const num = `${str(n.series)}${pad(int(n.number), 4)}/${pad(int(n.year), 2)}`;
  const type = ['N', 'R', 'C'].includes(str(n.type) || 'N') ? (str(n.type) || 'N') : 'N';
  const ref = type !== 'N' && n.referredNumber !== undefined ? ` ${str(n.referredSeries)}${pad(int(n.referredNumber), 4)}/${pad(int(n.referredYear), 2)}` : '';
  const lo = pad(int(q.lower ?? 0), 3), up = pad(q.upper === undefined ? 999 : int(q.upper), 3);
  const est = str(n.estimation) === 'EST' ? ' EST' : '';
  const end = str(n.endValidity);
  // « PERM » ou ce qui n'est pas une date : pas de fin (l'appli garde le NOTAM plutôt que de le perdre)
  const perm = icaoTime(end) === '' || int(end.slice(0, 4)) >= 9999;
  const has = (k: string) => n[k] !== undefined && n[k] !== null;
  const text = `${num} NOTAM${type}${ref}\n`
    + `Q) ${str(q.fir)}/${code}/${str(q.traffic)}/${str(q.purpose)}/${str(q.scope)}/${lo}/${up}/${str(n.coordinates)}${pad(n.radius === undefined ? 999 : int(n.radius), 3)}\n`
    + `A) ${str(n.itemA)} B) ${icaoTime(str(n.startValidity))} C) ${perm ? 'PERM' : icaoTime(end) + est}\n`
    + (has('itemD') && str(n.itemD) !== '' ? `D) ${str(n.itemD)}\n` : '')
    + `E) ${str(n.itemE)}`
    + (has('itemF') ? `\nF) ${str(n.itemF)}` : '') + (has('itemG') ? (has('itemF') ? ' ' : '\n') + `G) ${str(n.itemG)}` : '');
  const notam = {
    id: 'SIA' + (has('id') ? str(n.id) : num), number: num, selectionCode: code, minimumFl: lo, maximumFl: up,
    effectiveStart: str(n.startValidity), effectiveEnd: perm ? 'PERM' : end + est,
    // le texte une fois, comme la traduction OACI que l'appli lit d'abord : la moitié de la réponse
    text: '', affectedFir: str(q.fir), location: str(n.itemA),
  };
  return { properties: { coreNOTAMData: { notam, notamTranslation: [{ type: 'ICAO', formattedText: text }] } } };
}

const ENTITIES: Record<string, string> = { quot: '"', amp: '&', lt: '<', gt: '>', apos: "'", nbsp: ' ' };
export const htmlDecode = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) =>
  e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENTITIES[e.toLowerCase()] ?? m);

/** les NOTAM d'une réponse de SOFIA (le JSON est dans la case Message d'une page) ; une réponse sans liste est une erreur, jamais « 0 NOTAM » */
export function sofiaItems(html: string, status = 200): Rec[] {
  const m = /<div id="Message">([\s\S]*?)<\/div>/.exec(html);
  if (!m) throw new Error(`SOFIA ${status}`);
  let j: Rec | null = null;
  try { j = JSON.parse(htmlDecode(m[1])) as Rec; } catch { /* plus bas */ }
  if (status !== 200 || !j || !j.listnotams || typeof j.listnotams !== 'object') throw new Error(`SOFIA ${status} ${str(j?.message ?? m[1].replace(/<[^>]*>/g, '')).slice(0, 160)}`);
  // le même NOTAM est rangé sous plusieurs titres (par aérodrome, par objet)
  const items: Rec[] = [], seen = new Set<string>();
  const walk = (o: unknown) => {
    if (!o || typeof o !== 'object') return;
    const r = o as Rec;
    if (r.pibSection !== undefined && r.id !== undefined && r.qLine !== undefined) {
      if (seen.has(str(r.id))) return;
      seen.add(str(r.id));
      const f = sofiaFeature(r);
      if (f) items.push(f);
      return;
    }
    for (const v of Object.values(r)) walk(v);
  };
  walk(j.listnotams);
  return items;
}

/** ce que reçoit une appli d'avant le 13/11/2026 (sans full=1) : ni les déclencheurs d'un SUP AIP (…TT) ni les cercles Q) de plus de 30 NM */
export function servedFor(body: string, full: boolean): string {
  if (full) return body;
  try {
    const j = JSON.parse(body) as { items?: Rec[] };
    if (!Array.isArray(j.items)) return body;
    j.items = j.items.filter(f => {
      const c = ((f.properties as Rec)?.coreNOTAMData ?? {}) as Rec;
      const n = (c.notam ?? {}) as Rec;
      const text = str(((c.notamTranslation as Rec[] | undefined)?.[0])?.formattedText ?? n.text);
      if (/^Q[A-Z]{2}TT/.test(str(n.selectionCode))) return false;
      const m = /\bQ\)[^\n]*?\/\d{4}[NS]\d{5}[EW](\d{3})\b/.exec(text);
      return !(m && Number(m[1]) > 30);
    });
    return JSON.stringify(j);
  } catch { return body; }
}

// ---------------------------------------------------------------- ZSM

/** le texte de la source vérifié : une page d'erreur ou un fichier coupé est une erreur, jamais « pas de ZSM » ; les zones active=0 retirées */
export function zsmClean(body: string): [string, number] {
  if (body.length > ZSM_MAX) throw new Error('source file too big');
  body = body.replace(/\r\n/g, '\n');
  if (/<html|<!doctype/i.test(body)) throw new Error('source sent a web page');
  const parts = body.split(/^(?=AC\s)/m);
  const head = parts.shift() ?? '';
  if (!parts.length && !/ZSM/i.test(head)) throw new Error('source sent no OpenAir');
  const kept: string[] = [];
  for (const z of parts) {
    if (!/^D[PABC]\s/m.test(z)) throw new Error('zone without shape (file cut?)');
    if (/^\*\s*AUID\b.*\bactive=0\b/mi.test(z)) continue;
    kept.push(z.trimEnd() + '\n');
  }
  return [head.trimEnd() + '\n\n' + kept.join('\n'), kept.length];
}

// ---------------------------------------------------------------- le service

export class AppData {
  private notamDir: string; private zsmDir: string; private airDir: string;
  private relayRate = new Window(600e3, RELAY_RATE);
  private packRate = new Window(60e3, PACK_RATE);
  private notamMiss = new HourDay(NOTAM_MISS_PER_IP);
  private notamBudget = new HourDay(NOTAM_BUDGET);
  private notamPublic = new HourDay(NOTAM_PUBLIC_BUDGET);
  private notamBreaker = new Breaker(NOTAM_BREAKER);
  private notamFailed = new Map<string, number>();
  private notamRunning = new Map<string, Promise<void>>();
  private zsmBudget = new HourDay(ZSM_BUDGET);
  private zsmBreaker = new Breaker(1);
  private zsmRunning: Promise<void> | null = null;
  private airGz = new Map<string, { at: number; gz: Buffer }>();
  private timers: NodeJS.Timeout[] = [];
  private build: ReturnType<typeof spawn> | null = null;
  private airRunning = false;
  private notamOkAt = 0;
  private statusCache: { at: number; v: unknown } | null = null;
  private salt = randomBytes(16);
  private ua: string;

  readonly cfg: AppDataConfig;
  constructor(cfg: AppDataConfig) {
    this.cfg = cfg;
    this.notamDir = join(cfg.dir, 'notam'); this.zsmDir = join(cfg.dir, 'zsm'); this.airDir = join(cfg.dir, 'airspace');
    for (const d of [this.notamDir, this.zsmDir, this.airDir]) mkdirSync(d, { recursive: true });
    this.ua = `OpenParaglidersNetwork-data/1.0 (${cfg.contact || 'live.wesoar.fr'})`;
  }

  /** copie d'openAIP à tour de rôle, reconstruction des paquets le premier lundi du mois, ménage des caches ; vérifié tous les quarts d'heure */
  start() {
    const tick = () => { void this.maintain().catch(e => console.error('[data]', e)); };
    this.timers.push(setTimeout(tick, 30e3), setInterval(tick, 15 * 60e3));
  }
  stop() { for (const t of this.timers) clearTimeout(t); this.timers = []; }

  private async maintain(now = Date.now()) {
    this.maybeBuild(now);
    if (this.cfg.airspace && !this.airRunning) {
      this.airRunning = true;
      try { await this.mirrorAirspace(now); } finally { this.airRunning = false; }
    }
    // réponses NOTAM plus vieilles que NOTAM_KEEP
    for (const f of readdirSync(this.notamDir)) if (age(join(this.notamDir, f), now) > NOTAM_KEEP) try { unlinkSync(join(this.notamDir, f)); } catch { /* déjà parti */ }
  }

  private airStateFile() { return join(this.airDir, 'state.json'); }
  private airState(): AirState {
    try { const j = JSON.parse(readFileSync(this.airStateFile(), 'utf8')) as AirState; if (j && typeof j.checks === 'object') return j; } catch { /* jamais lu */ }
    return { checks: {}, day: '', n: 0 };
  }

  /** les pays dus (airspaceDue) un par un, une seconde entre deux ; un fichier n'est remplacé que s'il a changé et qu'il est complet */
  async mirrorAirspace(now = Date.now()) {
    const st = this.airState();
    const file = (c: string) => join(this.airDir, `${c.toLowerCase()}_asp_v2.txt`);
    const due = airspaceDue(OPENAIP_COUNTRIES, c => existsSync(file(c)), st, now);
    if (!due.length) return;
    const day = new Date(now).toISOString().slice(0, 10);
    if (st.day !== day) { st.day = day; st.n = 0; }
    let got = 0, same = 0, bad = 0;
    for (const c of due) {
      const f = `${c.toLowerCase()}_asp_v2.txt`, path = file(c);
      const had = existsSync(path);
      if (had) st.n++;
      const headers: Record<string, string> = { 'User-Agent': this.ua };
      if (had) headers['If-Modified-Since'] = new Date(statSync(path).mtimeMs).toUTCString();
      const check: AirCheck = { at: Date.now(), ok: false, version: st.checks[c]?.version };
      try {
        const r = await fetch(OPENAIP + f, { headers, signal: AbortSignal.timeout(120e3) });
        if (r.status === 304) { same++; check.ok = true; }
        else if (r.ok) {
          const body = Buffer.from(await r.arrayBuffer());
          const len = Number(r.headers.get('content-length'));
          if (!body.length || (Number.isFinite(len) && len > 0 && !r.headers.get('content-encoding') && len !== body.length)) throw new Error('cut');
          writeWhole(path, body);
          const lm = Date.parse(r.headers.get('last-modified') ?? '');
          if (Number.isFinite(lm)) { utimesSync(path, new Date(), new Date(lm)); check.version = lm; }
          this.airGz.delete(f);
          got++; check.ok = true;
        } else { bad++; }
      } catch { bad++; }
      st.checks[c] = check;
      writeWhole(this.airStateFile(), JSON.stringify(st));
      await new Promise(ok => setTimeout(ok, 1000));
    }
    st.last = { at: Date.now(), got, same, bad };
    writeWhole(this.airStateFile(), JSON.stringify(st));
    this.statusCache = null;
    console.log(`[data] openAIP : ${got} mis à jour, ${same} inchangés, ${bad} en échec`);
  }

  /** le premier lundi du mois après 01:17 UTC, une reconstruction des paquets si celle du mois n'a pas réussi (une à la fois, 6 h entre deux essais) */
  private maybeBuild(now: number) {
    if (!this.cfg.buildScript || this.build) return;
    const { due } = buildSlots(now);
    const okFile = join(this.cfg.dir, 'build-ok'), tryFile = join(this.cfg.dir, 'build-try');
    const doneAt = existsSync(okFile) ? statSync(okFile).mtimeMs : 0, triedAt = existsSync(tryFile) ? statSync(tryFile).mtimeMs : 0;
    if (doneAt >= due || now - triedAt < 6 * H) return;
    writeFileSync(tryFile, new Date(now).toISOString());
    const log = join(this.cfg.dir, 'build.log');
    writeFileSync(log, `${new Date(now).toISOString()} début\n`);
    const p = spawn(this.cfg.buildScript, [], { stdio: ['ignore', 'pipe', 'pipe'] });
    this.build = p;
    p.stdout?.on('data', b => appendFileSync(log, b));
    p.stderr?.on('data', b => appendFileSync(log, b));
    p.on('error', e => { appendFileSync(log, `${e}\n`); this.build = null; });
    p.on('exit', code => {
      this.build = null;
      appendFileSync(log, `${new Date().toISOString()} fin, code ${code}\n`);
      if (code === 0) writeFileSync(okFile, new Date().toISOString());
      this.statusCache = null;
      console.log(`[data] paquets d'obstacles : ${code === 0 ? 'publiés' : `échec (code ${code}), voir ${log}`}`);
    });
  }

  /** l'état de chaque donnée, public (/data/status, page /etat/) : rien d'autre que des dates, des nombres et la raison d'une panne ; gardé une minute */
  status(now = Date.now()) {
    if (this.statusCache && now - this.statusCache.at < 60e3) return this.statusCache.v;
    const iso = (t: number) => (t > 0 && Number.isFinite(t) ? new Date(t).toISOString() : null);
    const mtime = (f: string) => { try { return statSync(f).mtimeMs; } catch { return 0; } };
    const idx = (set: string) => {
      try {
        const j = JSON.parse(gunzipSync(readFileSync(join(this.cfg.packsDir, set, 'index.json.gz'))).toString()) as { date?: string; cells?: object; world?: boolean };
        return { date: j.date ?? null, squares: Object.keys(j.cells ?? {}).length, world: j.world !== false, published: iso(mtime(join(this.cfg.packsDir, set, 'index.json.gz'))) };
      } catch { return null; }
    };
    let packs = null;
    if (this.cfg.packsDir) {
      const log = (() => { try { return readFileSync(join(this.cfg.dir, 'build.log'), 'utf8'); } catch { return ''; } })();
      const end = /fin, code (\S+)\s*$/.exec(log.trimEnd());
      packs = {
        obstacles: idx('obstacles'), switzerland: idx('obstacles/ch'), sites: idx('sites'),
        build: this.cfg.buildScript ? {
          running: !!this.build, lastTry: iso(mtime(join(this.cfg.dir, 'build-try'))), lastOk: iso(mtime(join(this.cfg.dir, 'build-ok'))),
          lastCode: end ? (end[1] === 'null' ? null : Number(end[1])) : null, next: iso(buildSlots(now).next),
        } : null,
      };
    }
    let airspace = null;
    if (this.cfg.airspace) {
      const st = this.airState();
      const have = (c: string) => existsSync(join(this.airDir, `${c.toLowerCase()}_asp_v2.txt`));
      const checked = OPENAIP_COUNTRIES.map(c => st.checks[c]?.at ?? 0).filter(t => t > 0);
      const versions = OPENAIP_COUNTRIES.map(c => st.checks[c]?.version ?? mtime(join(this.airDir, `${c.toLowerCase()}_asp_v2.txt`))).filter(t => t > 0);
      // les prochains de la rotation, et quand : un mois après leur lecture, le lendemain d'un échec
      const dueAt = (c: string) => { const k = st.checks[c]; return k ? k.at + (k.ok ? AIRSPACE_EVERY : AIR_RETRY) : 0; };
      const queue = OPENAIP_COUNTRIES.filter(have).sort((a, b) => dueAt(a) - dueAt(b));
      airspace = {
        countries: OPENAIP_COUNTRIES.length, present: OPENAIP_COUNTRIES.filter(have).length, perDay: AIR_PER_DAY, everyDays: AIRSPACE_EVERY / DAY,
        oldestCheck: iso(checked.length ? Math.min(...checked) : 0), newestCheck: iso(checked.length ? Math.max(...checked) : 0),
        newestVersion: iso(versions.length ? Math.max(...versions) : 0),
        failing: OPENAIP_COUNTRIES.filter(c => st.checks[c] && !st.checks[c].ok),
        missing: OPENAIP_COUNTRIES.filter(c => !have(c)),
        next: queue.slice(0, AIR_PER_DAY).map(c => ({ country: c, checked: iso(st.checks[c]?.at ?? 0), due: iso(dueAt(c)) })),
        lastRun: st.last ? { ...st.last, at: iso(st.last.at) } : null,
      };
    }
    let zsm = null;
    if (this.cfg.zsmSource) {
      let m: Rec = {}; try { m = JSON.parse(readFileSync(join(this.zsmDir, 'zsm.json'), 'utf8')) as Rec; } catch { /* jamais lu */ }
      zsm = { fetchedAt: str(m.fetchedAt) || null, zones: typeof m.zones === 'number' ? m.zones : null, failing: this.zsmBreaker.why || null, failedAt: iso(this.zsmBreaker.at) };
    }
    const v = {
      now: iso(now), packs, airspace, zsm,
      notam: this.cfg.notamKeys.length ? {
        ok: this.notamBreaker.fails < NOTAM_BREAKER, lastOk: iso(this.notamOkAt), failing: this.notamBreaker.why || null, failedAt: iso(this.notamBreaker.at),
        areasCached: (() => { try { return readdirSync(this.notamDir).filter(f => age(join(this.notamDir, f), now) < NOTAM_FRESH).length; } catch { return 0; } })(),
      } : null,
    };
    this.statusCache = { at: now, v };
    return v;
  }

  /** true : la requête était pour /data/ et a reçu sa réponse */
  async handle(req: IncomingMessage, res: ServerResponse, path: string, q: URLSearchParams, ip: string): Promise<boolean> {
    if (!path.startsWith('/data/')) return false;
    const cors = { 'Access-Control-Allow-Origin': '*', 'X-Content-Type-Options': 'nosniff' };
    try {
      if (req.method === 'OPTIONS') throw new Reply(204, '', { 'Access-Control-Allow-Methods': 'GET', 'Access-Control-Allow-Headers': 'X-WSNav-Key', 'Access-Control-Max-Age': '86400' });
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new Reply(405, { error: 'method not allowed' });
      let m = /^\/data\/(obstacles|sites)\/((?:ch\/)?(?:index|-?\d{1,2}_-?\d{1,3})\.json)$/.exec(path);
      if (m) {
        if (m[1] === 'sites' && m[2].startsWith('ch/')) throw new Reply(404, { error: 'not found' });
        if (!this.packRate.hit(ip)) throw new Reply(429, { error: 'too many requests' }, { 'Retry-After': '60' });
        return this.file(req, res, join(this.cfg.packsDir, m[1], m[2] + '.gz'), 'application/json', m[2].endsWith('index.json') ? 'no-cache' : 'public, max-age=604800', cors);
      }
      if (path === '/data/status') throw new Reply(200, this.status());
      m = /^\/data\/airspace\/([a-z]{2}_asp_v2\.txt)$/.exec(path);
      if (m && this.cfg.airspace) return this.airspace(req, res, m[1], cors);
      if (path === '/data/notam' && this.cfg.notamKeys.length) { await this.notam(req, res, q, ip, cors); return true; }
      if (path === '/data/zsm' && this.cfg.zsmSource && this.cfg.zsmKeys.length) { await this.zsm(req, res, ip, cors); return true; }
      throw new Reply(404, { error: 'not found' });
    } catch (e) {
      if (!(e instanceof Reply)) { console.error('[data]', path, e); e = new Reply(500, { error: 'server error' }); }
      const r = e as Reply;
      const body = typeof r.body === 'string' ? r.body : JSON.stringify(r.body);
      res.writeHead(r.status, { ...cors, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...r.headers });
      res.end(req.method === 'HEAD' ? undefined : body);
      return true;
    }
  }

  /** un fichier déjà compressé, tel quel à qui prend gzip, décompressé pour les autres */
  private file(req: IncomingMessage, res: ServerResponse, gzPath: string, type: string, cache: string, cors: Record<string, string>): boolean {
    let st;
    try { st = statSync(gzPath); } catch { throw new Reply(404, { error: 'not found' }); }
    const etag = `"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`;
    const h = { ...cors, 'Content-Type': type, 'Cache-Control': cache, ETag: etag, Vary: 'Accept-Encoding', 'Access-Control-Expose-Headers': 'ETag' };
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, h); res.end(); return true; }
    if (acceptsGzip(req)) {
      res.writeHead(200, { ...h, 'Content-Encoding': 'gzip', 'Content-Length': String(st.size) });
      if (req.method === 'HEAD') { res.end(); return true; }
      createReadStream(gzPath).pipe(res);
    } else {
      const body = gunzipSync(readFileSync(gzPath));
      res.writeHead(200, { ...h, 'Content-Length': String(body.length) });
      res.end(req.method === 'HEAD' ? undefined : body);
    }
    return true;
  }

  private airspace(req: IncomingMessage, res: ServerResponse, f: string, cors: Record<string, string>): boolean {
    const path = join(this.airDir, f);
    let st;
    try { st = statSync(path); } catch { throw new Reply(404, { error: 'not found' }); }
    const h = { ...cors, 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-cache', 'Last-Modified': new Date(st.mtimeMs).toUTCString(), Vary: 'Accept-Encoding' };
    const ims = Date.parse(String(req.headers['if-modified-since'] ?? ''));
    if (Number.isFinite(ims) && Math.floor(st.mtimeMs / 1000) <= Math.floor(ims / 1000)) { res.writeHead(304, h); res.end(); return true; }
    if (acceptsGzip(req)) {
      let c = this.airGz.get(f);
      if (!c || c.at !== st.mtimeMs) { c = { at: st.mtimeMs, gz: gzipSync(readFileSync(path)) }; this.airGz.set(f, c); if (this.airGz.size > 40) this.airGz.delete(this.airGz.keys().next().value!); }
      res.writeHead(200, { ...h, 'Content-Encoding': 'gzip', 'Content-Length': String(c.gz.length) });
      res.end(req.method === 'HEAD' ? undefined : c.gz);
    } else {
      const body = readFileSync(path);
      res.writeHead(200, { ...h, 'Content-Length': String(body.length) });
      res.end(req.method === 'HEAD' ? undefined : body);
    }
    return true;
  }

  /** l'IP gardée en mémoire sous une empreinte (sel tiré au démarrage) */
  private ipId(ip: string) { return createHash('sha256').update(this.salt).update(ip).digest('hex').slice(0, 16); }

  private relayGate(req: IncomingMessage, ip: string, keys: string[]) {
    if (!keyOk(keys, req.headers['x-wsnav-key'] as string | undefined)) throw new Reply(403, { error: 'forbidden' });
    if (!this.relayRate.hit(this.ipId(ip))) throw new Reply(429, { error: 'too many requests' }, { 'Retry-After': '600' });
  }

  // ------------------------------------------------ NOTAM

  private async notam(req: IncomingMessage, res: ServerResponse, q: URLSearchParams, ip: string, cors: Record<string, string>) {
    if (q.has('health')) throw new Reply(200, { ok: this.notamBreaker.fails < NOTAM_BREAKER, source: 'sofia', failing: this.notamBreaker.why || undefined });
    this.relayGate(req, ip, this.cfg.notamKeys);
    const re = /^-?\d{1,3}(\.\d{1,8})?$/;
    const latIn = q.get('locationLatitude') ?? '', lonIn = q.get('locationLongitude') ?? '';
    if (!re.test(latIn) || !re.test(lonIn) || Math.abs(+latIn) > 90 || Math.abs(+lonIn) > 180) throw new Reply(400, { error: 'locationLatitude and locationLongitude (degrees) are required' });
    // le quart de degré, quoi que l'appli ait envoyé : des pilotes proches partagent une réponse
    const lat = Math.round(+latIn * 4) / 4 || 0, lon = Math.round(+lonIn * 4) / 4 || 0;
    const [body, cache] = await this.notamArea(lat, lon, this.ipId(ip), [this.notamBudget]);
    const out = servedFor(body, q.get('full') === '1');
    res.writeHead(200, { ...cors, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Cache': cache, 'Access-Control-Expose-Headers': 'X-Cache' });
    res.end(req.method === 'HEAD' ? undefined : out);
  }

  /** le relais NOTAM est réglé (NOTAM_KEYS) : la carte publique peut s'en servir aussi */
  get notamOn() { return this.cfg.notamKeys.length > 0; }

  /**
   * Les NOTAM autour d'un point de la carte publique (notams.ts), tirés de la même réserve que ceux des applis (mêmes
   * fichiers, même disjoncteur, même budget du serveur) avec un budget à elle en plus : les applis en vol passent avant.
   * null : rien de gardé et SOFIA pas redemandé (budget, panne).
   */
  async publicNotams(lat: number, lon: number, ip: string): Promise<{ items: unknown[]; at: number } | null> {
    if (!this.notamOn) return null;
    try {
      const [body] = await this.notamArea(lat, lon, this.ipId(ip), [this.notamPublic, this.notamBudget]);
      const j = JSON.parse(body) as { items?: unknown[]; fetchedAt?: string };
      const at = Date.parse(String(j.fetchedAt ?? ''));
      return Array.isArray(j.items) ? { items: j.items, at: Number.isFinite(at) ? at : Date.now() } : null;
    } catch (e) {
      if (!(e instanceof Reply)) console.error('[data] NOTAM de la carte :', (e as Error).message);
      return null;
    }
  }

  /**
   * La réponse de SOFIA pour un point (lat, lon déjà arrondis), et d'où elle vient (hit, miss, stale) : gardée une heure,
   * redemandée une fois à la fois ; la copie gardée (24 h) quand SOFIA ne peut pas être redemandé. Reply sinon.
   * `budgets` : les compteurs (heure, jour) à passer pour une nouvelle demande, en plus de celui de l'adresse.
   */
  private async notamArea(lat: number, lon: number, who: string, budgets: HourDay[]): Promise<[string, string]> {
    const key = createHash('md5').update(`sofia|${lat}|${lon}|${RADIUS_NM}`).digest('hex');
    const file = join(this.notamDir, `n_${key}.json`);
    const read = () => { try { const s = readFileSync(file, 'utf8'); const j = JSON.parse(s) as { items?: unknown }; return Array.isArray(j.items) ? s : null; } catch { return null; } };
    let c = age(file) < NOTAM_FRESH ? read() : null;
    if (c) return [c, 'hit'];
    // une seule demande à SOFIA par zone ; les autres attendent sa réponse
    let p = this.notamRunning.get(key);
    let mine = false;
    if (!p) {
      const failedAt = this.notamFailed.get(key) ?? 0;
      const stale = (status: number, wait: number, why: string): [string, string] => {
        const s = age(file) < NOTAM_KEEP ? read() : null;
        if (s) return [s, 'stale'];
        throw new Reply(status, { error: why }, { 'Retry-After': String(wait) });
      };
      if (Date.now() - failedAt < NOTAM_FAIL_PAUSE) return stale(503, NOTAM_FAIL_PAUSE / 1000, 'sofia unavailable');
      const w = this.notamBreaker.wait();
      if (w > 0) return stale(503, w, 'sofia unavailable');
      const [okIp, waitIp] = this.notamMiss.take(who);
      if (!okIp) return stale(429, waitIp, 'too many new areas from this address');
      for (const b of budgets) {
        const [ok, wait] = b.take('*');
        if (!ok) return stale(503, wait, 'server busy: new areas later');
      }
      mine = true;
      p = (async () => {
        try {
          const items = await this.fetchSofia(lat, lon);
          this.notamBreaker.ok();
          this.notamOkAt = Date.now();
          writeWhole(file, JSON.stringify({ items, fetchedAt: new Date().toISOString().replace(/\.\d+Z$/, '+00:00'), truncated: false, source: 'SIA' }));
          this.notamFailed.delete(key);
        } catch (e) {
          this.notamBreaker.fail(String((e as Error).message ?? e));
          this.notamFailed.set(key, Date.now());
          console.error('[data] NOTAM :', (e as Error).message);
          throw e;
        }
      })().finally(() => this.notamRunning.delete(key));
      this.notamRunning.set(key, p);
    }
    try { await p; } catch { /* plus bas : la copie gardée */ }
    c = read();
    if (c && age(file) < NOTAM_FRESH) return [c, mine ? 'miss' : 'hit'];
    // la copie gardée garde son fetchedAt : l'appli voit son âge
    if (c && age(file) < NOTAM_KEEP) return [c, 'stale'];
    throw new Reply(503, { error: 'sofia unavailable' }, { 'Retry-After': String(NOTAM_FAIL_PAUSE / 1000) });
  }

  private async fetchSofia(lat: number, lon: number): Promise<Rec[]> {
    const ua = 'WS-Nav-NOTAM/1.0 (+https://nav.wesoar.fr)';
    const s = await fetch(`${SOFIA}/sofia/pages/cgu.html`, { headers: { 'User-Agent': ua }, redirect: 'manual', signal: AbortSignal.timeout(20e3) });
    const session = /JSESSIONID=([^;\s]+)/.exec(s.headers.get('set-cookie') ?? '')?.[1];
    if (!session) throw new Error(`SOFIA session ${s.status}`);
    const form = new URLSearchParams({
      ':operation': 'postAreaPibRequest', valid_from: new Date().toISOString().replace(/\.\d+Z$/, 'Z'), duration: '4800',
      traffic: 'VI', fl_lower: '0', fl_upper: '999', radius: String(RADIUS_NM), lat: sofiaCoord(lat, false), long: sofiaCoord(lon, true),
      uuid: randomBytes(16).toString('hex'), isFromSofia: 'true',
    });
    const r = await fetch(`${SOFIA}/sofia`, {
      method: 'POST', redirect: 'manual', body: form, signal: AbortSignal.timeout(60e3),
      headers: { 'User-Agent': ua, Cookie: `JSESSIONID=${session}`, 'X-Requested-With': 'XMLHttpRequest', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
    });
    const html = await r.text();
    if (html.length > 32 << 20) throw new Error('SOFIA answer too big');
    return sofiaItems(html, r.status);
  }

  // ------------------------------------------------ ZSM

  get zsmOn() { return this.cfg.zsmSource !== ''; }

  /** les ZSM des cartes du serveur (airspaces.ts) : la même copie que celle des applis ; null : aucune de moins de ZSM_KEEP */
  async publicZsm(): Promise<{ text: string; at: number } | null> {
    if (!this.zsmOn) return null;
    // une copie d'hier sert pendant que sa source est relue : la carte n'attend pas SpotAiR
    const file = join(this.zsmDir, 'zsm.txt.gz'), copy = this.zsmCopy();
    if (age(file) >= ZSM_KEEP) await copy; else copy.catch(() => { /* la copie d'avant sert */ });
    const at = Date.parse(str(this.zsmMeta().fetchedAt));
    return age(file) < ZSM_KEEP && Number.isFinite(at) ? { text: gunzipSync(readFileSync(file)).toString(), at } : null;
  }

  /** la copie des ZSM, relue à sa source une fois par jour au plus */
  private async zsmCopy(): Promise<{ file: string; meta: Rec; cache: string }> {
    const file = join(this.zsmDir, 'zsm.txt.gz'), metaFile = join(this.zsmDir, 'zsm.json');
    let cache = 'hit';
    if (age(file) >= ZSM_FRESH) {
      this.zsmRunning ??= this.zsmRead(file, metaFile, this.zsmMeta()).finally(() => { this.zsmRunning = null; });
      try { await this.zsmRunning; cache = 'miss'; } catch { cache = 'stale'; }
    }
    return { file, meta: this.zsmMeta(), cache };
  }

  private zsmMeta(): Rec { try { return JSON.parse(readFileSync(join(this.zsmDir, 'zsm.json'), 'utf8')) as Rec; } catch { return {}; } }

  private async zsm(req: IncomingMessage, res: ServerResponse, ip: string, cors: Record<string, string>) {
    this.relayGate(req, ip, this.cfg.zsmKeys);
    const { file, meta, cache } = await this.zsmCopy();
    if (age(file) >= ZSM_KEEP) throw new Reply(503, { error: 'ZSM source unavailable' }, { 'Retry-After': String(Math.max(60, this.zsmBreaker.wait())) });
    const gz = readFileSync(file);
    const h = { ...cors, 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Fetched-At': str(meta.fetchedAt), 'X-Cache': cache, Vary: 'Accept-Encoding', 'Access-Control-Expose-Headers': 'X-Fetched-At, X-Cache' };
    if (acceptsGzip(req)) { res.writeHead(200, { ...h, 'Content-Encoding': 'gzip' }); res.end(req.method === 'HEAD' ? undefined : gz); }
    else { res.writeHead(200, h); res.end(req.method === 'HEAD' ? undefined : gunzipSync(gz)); }
  }

  private async zsmRead(file: string, metaFile: string, m: Rec) {
    if (this.zsmBreaker.wait() > 0) throw new Error('paused after a failure');
    const [ok] = this.zsmBudget.take('*');
    if (!ok) throw new Error('budget of source reads spent');
    const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
    try {
      const headers: Record<string, string> = { 'User-Agent': `WSNav-zsm/1.0 (${this.cfg.contact || 'WS Nav'})`, Accept: 'text/plain' };
      if (existsSync(file) && m.etag) headers['If-None-Match'] = str(m.etag);
      if (existsSync(file) && m.lastModified) headers['If-Modified-Since'] = str(m.lastModified);
      const r = await fetch(this.cfg.zsmSource, { headers, signal: AbortSignal.timeout(30e3) });
      let gz: Buffer;
      if (r.status === 304 && existsSync(file)) {
        // mêmes zones, vérifiées maintenant : la date du texte le dit
        gz = gzipSync(gunzipSync(readFileSync(file)).toString().replace(/^\* FETCHED_AT: .*$/m, `* FETCHED_AT: ${now}`));
      } else {
        if (r.status !== 200) throw new Error(`source answered ${r.status}`);
        const [text, zones] = zsmClean(await r.text());
        gz = gzipSync(`* FETCHED_AT: ${now}\n* SOURCE: SpotAiR – FFVL, ${this.cfg.zsmSource}\n${text}`);
        m = { zones, etag: r.headers.get('etag') ?? '', lastModified: r.headers.get('last-modified') ?? '' };
      }
      this.zsmBreaker.ok();
      writeWhole(file, gz);
      writeWhole(metaFile, JSON.stringify({ ...m, fetchedAt: now }));
    } catch (e) {
      this.zsmBreaker.fail(String((e as Error).message ?? e));
      console.error('[data] ZSM :', (e as Error).message);
      throw e;
    }
  }
}
