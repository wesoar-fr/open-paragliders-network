// Les espaces aériens des cartes du serveur (carte publique, lien de suivi) : les fichiers par pays d'openAIP (OpenAIR
// v2), que le serveur va chercher lui-même (storage.openaip.net n'envoie pas d'en-tête CORS). Un pays est lu la
// première fois qu'une carte regarde chez lui, gardé en mémoire et dans DATA_DIR/airspaces/, et redemandé une
// fois par jour (If-Modified-Since ; WeSoar, 30/12/2026 : « fait chaque jour »). Les pages reçoivent en GeoJSON les zones d'une vue : GET /api/v1/airspaces?bbox=.
// Les ZSM (nids du gypaète, saison du 1er novembre au 15 août) viennent de SpotAiR – FFVL quand le serveur les lit
// (appdata.ts), à la place de la copie figée d'openAIP, comme dans l'appli. La réponse dit aussi d'où et de quand vient
// chaque pays de la vue, et ceux qui manquent (WeSoar, 30/12/2026).
// Données openAIP sous CC BY-NC 4.0 (© openAIP / Garrecht Avionik GmbH) : montrées gratuitement, jamais vendues.

import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { parseOpenAir, type Limit, type Zone } from './openair.ts';

type Box = [number, number, number, number];

/** la vue la plus large servie (degrés de côté) : les pages ne demandent qu'à partir du zoom 8 */
export const MAX_SPAN = 8;
const DAY = 24 * 3600e3;
/** openAIP refait tous ses fichiers chaque nuit, de 01:00 à 04:10 UTC (mesuré le 30/12/2026) : relus à partir de 05:00 UTC */
const EXPORT_READY = 5 * 3600e3;
/** la dernière heure de relecture passée : un pays lu avant est à relire */
export const exportSlot = (now: number) => Math.floor((now - EXPORT_READY) / DAY) * DAY + EXPORT_READY;
/** après une panne, un pays est redemandé au plus une fois par RETRY_MS ; une copie de plus de STALE_MS n'est pas montrée
 *  sans avoir d'abord redemandé */
const RETRY_MS = 10 * 60e3, STALE_MS = 2 * DAY;
/** pays gardés lus en mémoire (les fichiers restent sur le disque) ; réponses gardées prêtes, et combien de temps */
const KEEP_COUNTRIES = 30, KEEP_ANSWERS = 64, ANSWER_MS = 10 * 60e3;
/** un fichier plus gros est refusé (celui de la France fait 1,5 Mo) */
const MAX_FILE = 64 * 1048576;
/** plancher au-dessus duquel aucune voile ne monte : la zone n'est pas montrée (FL195, m) */
const HIGH_FLOOR_M = 5944;
/** les grandes zones d'information (FIR, secteurs SIV, routes, régions de contrôle de la haute altitude) couvrent tout :
 *  elles ne disent rien à un pilote de vol libre et cacheraient le reste */
const SKIP_TYPES = new Set(['FIR', 'UIR', 'FIS', 'LTA', 'UTA', 'AWY']);
/** rouge : réglementées, dangereuses, interdites, restrictions de survol ; bleu : zones des aérodromes et du contrôle */
const RED = new Set(['R', 'P', 'Q', 'D', 'GP', 'RESTRICTED', 'DANGER', 'PROHIBITED', 'TFR', 'OFR', 'ALERT', 'WARNING']);
const BLUE = new Set(['CTR', 'TMA', 'CTA', 'ATZ', 'MATZ', 'HTZ']);

/**
 * Les pays dont openAIP publie les espaces aériens, chacun dans une ou plusieurs boîtes [ouest, sud, est, nord] (degrés)
 * qui le contiennent, un peu larges : une vue qui touche une boîte demande ce pays. Toute l'Europe et les pays où l'on
 * vole ailleurs ; les petites îles lointaines sont laissées.
 */
export const COUNTRIES: Record<string, Box[]> = {
  // Europe
  AL: [[19.2, 39.6, 21.1, 42.7]], AT: [[9.5, 46.4, 17.2, 49.0]], BA: [[15.7, 42.5, 19.7, 45.3]], BE: [[2.5, 49.5, 6.4, 51.5]],
  BG: [[22.3, 41.2, 28.6, 44.2]], BY: [[23.1, 51.2, 32.8, 56.2]], CH: [[5.9, 45.8, 10.5, 47.8]], CY: [[32.2, 34.5, 34.6, 35.7]],
  CZ: [[12.0, 48.5, 18.9, 51.1]], DE: [[5.8, 47.2, 15.1, 55.1]], DK: [[8.0, 54.5, 15.2, 57.8]], EE: [[21.7, 57.5, 28.3, 59.7]],
  ES: [[-9.4, 35.9, 4.4, 43.8], [-18.2, 27.6, -13.4, 29.5]], FI: [[20.5, 59.7, 31.6, 70.1]], FO: [[-7.7, 61.4, -6.2, 62.4]],
  FR: [[-5.2, 41.3, 9.6, 51.1]], GB: [[-8.7, 49.8, 1.8, 60.9]], GE: [[40.0, 41.0, 46.8, 43.6]], GR: [[19.3, 34.8, 29.7, 41.8]],
  HR: [[13.4, 42.4, 19.5, 46.6]], HU: [[16.1, 45.7, 22.9, 48.6]], IE: [[-10.7, 51.4, -5.9, 55.4]], IM: [[-4.8, 54.0, -4.3, 54.4]],
  IS: [[-24.6, 63.3, -13.4, 66.6]], IT: [[6.6, 35.4, 18.6, 47.1]], LT: [[20.9, 53.9, 26.9, 56.5]], LU: [[5.7, 49.4, 6.6, 50.2]],
  LV: [[20.9, 55.6, 28.3, 58.1]], MD: [[26.6, 45.4, 30.2, 48.5]], MK: [[20.4, 40.8, 23.1, 42.4]], MT: [[14.1, 35.8, 14.6, 36.1]],
  NL: [[3.3, 50.7, 7.3, 53.6]], NO: [[4.5, 57.9, 31.2, 71.2]], PL: [[14.1, 49.0, 24.2, 54.9]],
  PT: [[-9.6, 36.9, -6.1, 42.2], [-17.3, 32.4, -16.2, 33.2], [-31.3, 36.9, -24.9, 39.8]], RO: [[20.2, 43.6, 29.8, 48.3]],
  RS: [[18.8, 42.2, 23.0, 46.2]], RU: [[19.6, 41.1, 180, 82.0]], SE: [[10.9, 55.3, 24.2, 69.1]], SI: [[13.3, 45.4, 16.6, 46.9]],
  SK: [[16.8, 47.7, 22.6, 49.6]], TR: [[25.6, 35.8, 44.8, 42.1]],
  // Caucase, Asie centrale, Proche et Moyen-Orient
  AM: [[43.4, 38.8, 46.7, 41.3]], AZ: [[44.7, 38.3, 50.4, 41.9]], KZ: [[46.4, 40.5, 87.4, 55.5]], UZ: [[55.9, 37.1, 73.2, 45.6]],
  TJ: [[67.3, 36.6, 75.2, 41.1]], TM: [[52.4, 35.1, 66.7, 42.8]], AE: [[51.5, 22.6, 56.4, 26.1]], BH: [[50.3, 25.7, 50.9, 26.4]],
  IL: [[34.2, 29.4, 35.9, 33.4]], IR: [[44.0, 25.0, 63.4, 39.8]], OM: [[51.9, 16.6, 59.9, 26.4]], QA: [[50.7, 24.4, 51.7, 26.2]],
  SA: [[34.5, 16.3, 55.7, 32.2]], AF: [[60.5, 29.3, 75.0, 38.5]],
  // Asie
  CN: [[73.5, 18.1, 134.8, 53.6]], HK: [[113.8, 22.1, 114.5, 22.6]], ID: [[95.0, -11.0, 141.1, 6.1]], IN: [[68.1, 6.7, 97.4, 35.7]],
  JP: [[122.9, 24.0, 146.0, 45.6]], KP: [[124.2, 37.6, 130.7, 43.0]], LA: [[100.0, 13.9, 107.7, 22.5]], LK: [[79.6, 5.9, 81.9, 9.9]],
  MM: [[92.2, 9.6, 101.2, 28.6]], MN: [[87.7, 41.5, 119.9, 52.2]], MV: [[72.6, -0.7, 73.8, 7.1]], MY: [[99.6, 0.8, 119.3, 7.4]],
  NP: [[80.0, 26.3, 88.2, 30.5]], PH: [[116.9, 4.6, 126.7, 21.2]], PK: [[60.8, 23.6, 77.9, 37.1]], TH: [[97.3, 5.6, 105.7, 20.5]],
  TL: [[124.0, -9.5, 127.4, -8.1]], BN: [[114.0, 4.0, 115.4, 5.1]],
  // Afrique
  AO: [[11.6, -18.1, 24.1, -4.4]], BF: [[-5.6, 9.4, 2.4, 15.1]], BJ: [[0.7, 6.1, 3.9, 12.5]], BW: [[19.9, -27.0, 29.4, -17.8]],
  CF: [[14.4, 2.2, 27.5, 11.0]], CG: [[11.1, -5.1, 18.7, 3.8]], CM: [[8.4, 1.6, 16.2, 13.1]], DJ: [[41.7, 10.9, 43.5, 12.8]],
  DZ: [[-8.7, 18.9, 12.0, 37.1]], GA: [[8.6, -4.0, 14.6, 2.4]], GQ: [[5.5, -1.5, 11.4, 3.8]], GW: [[-16.8, 10.8, -13.6, 12.7]],
  KE: [[33.9, -4.7, 41.9, 5.0]], KM: [[43.2, -12.5, 44.6, -11.3]], LY: [[9.3, 19.5, 25.2, 33.2]], MA: [[-17.1, 21.3, -1.0, 35.9]],
  MG: [[43.2, -25.7, 50.5, -11.9]], ML: [[-12.3, 10.1, 4.3, 25.0]], MR: [[-17.1, 14.7, -4.8, 27.3]], MU: [[57.3, -20.6, 57.9, -19.9]],
  MW: [[32.6, -17.2, 35.9, -9.3]], MZ: [[30.2, -26.9, 40.9, -10.4]], NA: [[11.7, -29.0, 25.3, -16.9]], NE: [[0.1, 11.6, 16.0, 23.6]],
  RE: [[55.2, -21.4, 55.9, -20.8]], RW: [[28.8, -2.9, 30.9, -1.0]], SC: [[46.2, -10.3, 56.3, -3.7]], SN: [[-17.6, 12.3, -11.3, 16.7]],
  SO: [[40.9, -1.7, 51.5, 12.0]], SS: [[23.4, 3.4, 36.0, 12.3]], TD: [[13.4, 7.4, 24.0, 23.5]], TG: [[-0.2, 6.1, 1.8, 11.2]],
  TN: [[7.5, 30.2, 11.6, 37.6]], ZA: [[16.4, -34.9, 32.9, -22.1]],
  // Amériques
  AR: [[-73.6, -55.1, -53.6, -21.7]], BR: [[-74.0, -33.8, -28.8, 5.3]], CA: [[-141.1, 41.6, -52.6, 83.2]], CL: [[-75.8, -56.0, -66.4, -17.5]],
  CO: [[-79.1, -4.3, -66.8, 12.5]], CR: [[-86.0, 8.0, -82.5, 11.3]], CW: [[-69.2, 12.0, -68.7, 12.4]], FK: [[-61.4, -52.5, -57.7, -51.2]],
  GL: [[-73.3, 59.7, -11.3, 83.7]], GY: [[-61.4, 1.2, -56.5, 8.6]], MX: [[-118.5, 14.5, -86.7, 32.8]], PR: [[-67.3, 17.9, -65.2, 18.6]],
  PY: [[-62.7, -27.6, -54.2, -19.3]], UY: [[-58.5, -35.0, -53.0, -30.1]], VE: [[-73.4, 0.6, -59.8, 12.2]],
  US: [[-125.0, 24.4, -66.9, 49.4], [-180, 51.2, -129.9, 71.5], [-160.3, 18.9, -154.8, 22.3]],
  // Océanie
  AU: [[112.9, -43.7, 153.7, -10.0]], NC: [[163.5, -22.8, 168.2, -19.5]], NZ: [[166.4, -47.3, 178.6, -34.3]],
  PF: [[-154.8, -27.7, -134.9, -7.9]], PG: [[140.8, -11.7, 156.0, -1.3]], VU: [[166.5, -20.3, 170.3, -13.0]],
};
/** marge autour des boîtes (degrés) : un pays vu de l'autre côté de sa frontière est demandé aussi */
const PAD = 0.25;

/** les pays d'une vue [ouest, sud, est, nord] (codes ISO en majuscules, triés) ; aucun pour une vue de plus de MAX_SPAN° */
export function countriesFor(b: Box): string[] {
  const [w, s, e, n] = b;
  if (!(e > w && n > s) || e - w > MAX_SPAN || n - s > MAX_SPAN) return [];
  return Object.keys(COUNTRIES).filter(iso => COUNTRIES[iso].some(c => w <= c[2] + PAD && e >= c[0] - PAD && s <= c[3] + PAD && n >= c[1] - PAD)).sort();
}

/** une zone prête à partir : ses propriétés et son contour arrondis une fois pour toutes */
interface Ready { key: string; bbox: Box; until: number; props: Record<string, string | number | boolean | null>; ring: [number, number][]; act: [number, number][] }
/** une zone de la vue telle que les NOTAM la lisent (notams.ts linkActivations) */
export interface ViewZone { k: string; name: string; type: string; notam: boolean; act: [number, number][]; bbox: Box; lower: Limit; upper: Limit }
interface Country { zones: Ready[]; checked: number; modified: string; failed: number; loading: Promise<void> | null; used: number; stamp: number }

const r5 = (v: number) => Math.round(v * 1e5) / 1e5;

/** couleur d'une zone : r (rouge), c (bleu, contrôle), o (gris) */
export function kindOf(z: Pick<Zone, 'cls' | 'type'>): 'r' | 'c' | 'o' {
  if (RED.has(z.type) || (!z.type && RED.has(z.cls))) return 'r';
  if (BLUE.has(z.type) || (!z.type && BLUE.has(z.cls))) return 'c';
  return 'o';
}

/** les zones montrées d'un fichier : sans les grandes zones d'information ni celles qui commencent trop haut */
export function readyZones(text: string): Ready[] {
  const out: Ready[] = [];
  for (const z of parseOpenAir(text)) {
    if (SKIP_TYPES.has(z.type) || /^(FIR|UIR)$/.test(z.cls)) continue;
    if (z.lower.m !== null && z.lower.ref !== 'AGL' && z.lower.ref !== 'GND' && z.lower.m >= HIGH_FLOOR_M) continue;
    const ring = z.ring.map(([lo, la]) => [r5(lo), r5(la)] as [number, number]);
    const until = z.act.length ? Math.max(...z.act.map(a => a[1])) : Infinity;
    const key = [z.name, z.lower.text, z.upper.text, ring[0][0].toFixed(3), ring[0][1].toFixed(3)].join('|');
    out.push({
      key, bbox: z.bbox, until, ring, act: z.act,
      props: {
        // k : la clé courte de la zone, par laquelle les NOTAM de la vue la changent (GET /api/v1/notams)
        k: createHash('sha1').update(key).digest('base64url').slice(0, 10), name: z.name, cls: z.cls, type: z.type, kind: kindOf(z),
        lower: z.lower.text, lowerM: z.lower.m, lowerRef: z.lower.ref, upper: z.upper.text, upperM: z.upper.m, upperRef: z.upper.ref,
        // les fenêtres d'activation, « début/fin » en secondes UTC séparées par des virgules ; notam : activée par NOTAM
        act: z.act.map(a => `${a[0]}/${a[1]}`).join(','), notam: z.notam,
      },
    });
  }
  return out;
}

/** complete : aucun pays de la vue ne manque */
export interface Answer { json: string; gz: Buffer | null; complete: boolean }
/** l'état d'un pays de la vue : ok ; old : pas relu quand il le fallait, la copie d'avant sert ; none : openAIP n'y publie
 *  aucune zone ; failed : pas chargé */
export type CountryState = 'ok' | 'old' | 'none' | 'failed';
export type ZsmSource = () => Promise<{ text: string; at: number } | null>;
const isOpenAipZsm = (z: Ready) => /^ZSM\b/i.test(String(z.props.name));

export class Airspaces {
  private countries = new Map<string, Country>();
  private answers = new Map<string, { at: number; a: Answer }>();
  private stamp = 0;
  /** les ZSM de SpotAiR – FFVL (AppData.publicZsm) ; null : celles d'openAIP */
  zsm: ZsmSource | null = null;
  private zsmRead: { at: number; zones: Ready[] } | null = null;
  private readonly dir: string;
  private readonly base: string;
  private readonly get: typeof fetch;
  private readonly now: () => number;

  /** dir : où garder les fichiers ; base : l'adresse des fichiers d'openAIP (finit par /) */
  constructor(dir: string, base: string, get: typeof fetch = fetch, now = () => Date.now()) {
    this.dir = dir; this.base = base.endsWith('/') ? base : base + '/'; this.get = get; this.now = now;
  }

  /** les zones d'une vue, en GeoJSON ; null : vue trop large ou à l'envers */
  async geojson(b: Box): Promise<Answer | null> {
    const isos = countriesFor(b);
    if (!(b[2] > b[0] && b[3] > b[1]) || b[2] - b[0] > MAX_SPAN || b[3] - b[1] > MAX_SPAN) return null;
    const zsm = await this.load(isos);
    const key = b.join(',') + '|' + (zsm?.at ?? 0) + '|' + isos.map(iso => { const c = this.countries.get(iso); return c ? `${c.stamp}/${c.checked}/${c.failed}` : 0; }).join(',');
    const t = this.now(), hit = this.answers.get(key);
    if (hit && t - hit.at < ANSWER_MS) return hit.a;
    const features = this.inView(b, isos, zsm).map(z => ({ type: 'Feature', properties: z.props, geometry: { type: 'Polygon', coordinates: [z.ring] } }));
    const countries = isos.map(iso => {
      const c = this.countries.get(iso), bad = !c || c.failed > c.checked;
      const state: CountryState = c?.zones.length ? (bad ? 'old' : 'ok') : bad || !c?.checked ? 'failed' : 'none';
      // checked : relu chez openAIP ; modified : la date du fichier (s)
      return { iso, state, checked: Math.floor((c?.checked ?? 0) / 1000), modified: Math.floor((Date.parse(c?.modified ?? '') || 0) / 1000) };
    });
    const json = JSON.stringify({ type: 'FeatureCollection', countries, zsm: zsm ? { source: 'spotair', at: Math.floor(zsm.at / 1000) } : { source: 'openaip', at: 0 }, features });
    const a: Answer = { json, gz: json.length > 1024 ? gzipSync(json, { level: 6 }) : null, complete: !countries.some(c => c.state === 'failed') };
    this.answers.delete(key);
    this.answers.set(key, { at: t, a });
    while (this.answers.size > KEEP_ANSWERS) this.answers.delete(this.answers.keys().next().value!);
    return a;
  }

  /** les zones d'une vue, encore actives, pour les NOTAM ; [] : vue trop large */
  async zonesIn(b: Box): Promise<ViewZone[]> {
    const isos = countriesFor(b);
    const zsm = await this.load(isos);
    return this.inView(b, isos, zsm).map(z => ({ k: String(z.props.k), name: String(z.props.name), type: String(z.props.type), notam: z.props.notam === true, act: z.act, bbox: z.bbox,
      lower: { text: String(z.props.lower), m: z.props.lowerM, ref: z.props.lowerRef } as Limit, upper: { text: String(z.props.upper), m: z.props.upperM, ref: z.props.upperRef } as Limit }));
  }

  /** les pays et les ZSM prêts ; rend les ZSM de SpotAiR, null : celles d'openAIP servent */
  private async load(isos: string[]): Promise<{ at: number; zones: Ready[] } | null> {
    const [z] = await Promise.all([this.zsm?.().catch(() => null) ?? null, ...isos.map(iso => this.country(iso))]) as [Awaited<ReturnType<ZsmSource>>, ...unknown[]];
    if (!z) return null;
    if (this.zsmRead?.at !== z.at) {
      const zones = readyZones(z.text);
      for (const r of zones) { r.props.type = 'PARK'; r.props.zsm = true; r.props.kind = 'o'; }
      this.zsmRead = { at: z.at, zones };
    }
    return this.zsmRead;
  }

  /** les zones de la vue, encore actives, une fois (une zone de frontière est dans les fichiers des deux pays) */
  private inView(b: Box, isos: string[], zsm: { zones: Ready[] } | null): Ready[] {
    const seen = new Set<string>(), out: Ready[] = [], nowS = this.now() / 1000;
    const take = (zones: Ready[], skipZsm: boolean) => {
      for (const z of zones) {
        if (z.bbox[0] > b[2] || z.bbox[2] < b[0] || z.bbox[1] > b[3] || z.bbox[3] < b[1] || z.until < nowS || seen.has(z.key) || (skipZsm && isOpenAipZsm(z))) continue;
        seen.add(z.key);
        out.push(z);
      }
    };
    for (const iso of isos) take(this.countries.get(iso)?.zones ?? [], !!zsm);
    if (zsm) take(zsm.zones, false);
    return out;
  }

  /** un pays prêt : de la mémoire, sinon du disque, sinon d'openAIP ; redemandé en arrière-plan une fois par jour */
  private async country(iso: string): Promise<void> {
    const t = this.now();
    let c = this.countries.get(iso);
    if (!c) {
      c = this.fromDisk(iso);
      this.countries.set(iso, c);
      this.forget();
    }
    c.used = t;
    const due = c.checked < exportSlot(t) && t - c.failed > RETRY_MS;
    if (due && !c.loading) {
      const cc = c;
      cc.loading = this.download(iso, cc).finally(() => { cc.loading = null; });
    }
    // on attend openAIP la première fois, et pour un pays que personne n'a regardé depuis deux jours ; sinon la copie
    // gardée sert pendant qu'il répond
    if (c.loading && t - c.checked > STALE_MS) await c.loading;
  }

  private fromDisk(iso: string): Country {
    const c: Country = { zones: [], checked: 0, modified: '', failed: 0, loading: null, used: 0, stamp: ++this.stamp };
    try {
      const meta = JSON.parse(readFileSync(join(this.dir, `${iso.toLowerCase()}.json`), 'utf8'));
      const file = join(this.dir, `${iso.toLowerCase()}_asp_v2.txt`);
      c.checked = Number(meta.checked) || 0;
      c.modified = typeof meta.modified === 'string' ? meta.modified : '';
      if (existsSync(file)) c.zones = readyZones(readFileSync(file, 'utf8'));
    } catch { /* pas encore gardé */ }
    return c;
  }

  private async download(iso: string, c: Country) {
    const name = `${iso.toLowerCase()}_asp_v2.txt`;
    try {
      const r = await this.get(this.base + name, {
        headers: { 'User-Agent': 'open-paragliders-network', ...(c.modified && c.zones.length ? { 'If-Modified-Since': c.modified } : {}) },
        signal: AbortSignal.timeout(30000),
      });
      if (r.status === 304) { c.checked = this.now(); this.saveMeta(iso, c); return; }
      // un pays qu'openAIP ne publie pas : rien, redemandé le lendemain
      if (r.status === 404) { c.zones = []; c.checked = this.now(); c.stamp = ++this.stamp; this.saveMeta(iso, c); return; }
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      if (Number(r.headers.get('content-length') ?? 0) > MAX_FILE) throw new Error('fichier trop gros');
      const text = await r.text();
      if (text.length > MAX_FILE) throw new Error('fichier trop gros');
      c.zones = readyZones(text);
      c.modified = r.headers.get('last-modified') ?? '';
      c.checked = this.now();
      c.stamp = ++this.stamp;
      try {
        mkdirSync(this.dir, { recursive: true });
        writeFileSync(join(this.dir, name + '.tmp'), text);
        renameSync(join(this.dir, name + '.tmp'), join(this.dir, name));
        this.saveMeta(iso, c);
      } catch (e) { console.error('[espaces aériens]', iso, 'non gardé :', (e as Error).message); }
    } catch (e) {
      c.failed = this.now();
      console.error('[espaces aériens]', iso, (e as Error).message);
    }
  }

  private saveMeta(iso: string, c: Country) {
    try {
      mkdirSync(this.dir, { recursive: true });
      writeFileSync(join(this.dir, `${iso.toLowerCase()}.json`), JSON.stringify({ checked: c.checked, modified: c.modified }));
    } catch { /* disque plein : redemandé au prochain démarrage */ }
  }

  /** au-delà de KEEP_COUNTRIES pays en mémoire, les moins récemment vus sont oubliés (leur fichier reste) */
  private forget() {
    if (this.countries.size <= KEEP_COUNTRIES) return;
    const old = [...this.countries].filter(([, c]) => !c.loading).sort((a, b) => a[1].used - b[1].used);
    for (const [iso] of old.slice(0, this.countries.size - KEEP_COUNTRIES)) this.countries.delete(iso);
  }
}
