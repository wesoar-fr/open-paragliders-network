// Les balises météo (vent en direct) des cartes du serveur (carte publique, lien de suivi), comme dans l'appli WS Nav
// (src/nav/windStations.ts) : celles de winds.mobi (FFVL, OpenWindMap / Pioupiou, Holfuy, MeteoSuisse, SLF, METAR…) et
// celles d'un serveur de balises au même format (le serveur de WeSoar : GeoSphere Austria, DWD, Haut-Adige, Trentin,
// Météo-France, METAR), lus par ce serveur et jamais par les pages : la clé du serveur de balises ne quitte pas le
// serveur, et winds.mobi reçoit une demande par endroit et par CACHE_MS quel que soit le nombre de lecteurs.
// Chaque source n'est lue qu'avec l'accord de son exploitant (STATIONS_WINDSMOBI, STATIONS_URL : rien par défaut).
// GET /api/v1/stations?lat=&lon=&r= : les balises à moins de r km (MIN_KM à MAX_KM), mesurées il y a moins de MAX_AGE.

/** une balise comme la reçoivent les pages : vitesses en km/h, direction d'où vient le vent, heure de la mesure (Unix) */
export interface Station { id: string; n: string; p: string; lat: number; lon: number; alt: number | null; t: number; dir: number | null; avg: number | null; max: number | null }

export const MIN_KM = 60, MAX_KM = 150;
/** une mesure plus vieille n'est pas servie (l'appli : MAX_AGE) */
const MAX_AGE = 3 * 3600;
/** une réponse est gardée ce temps pour son endroit (les balises mesurent toutes les 1 à 10 min) */
const CACHE_MS = 3 * 60e3;
/** endroits gardés ; demandes aux sources en même temps au plus ; une source qui ne répond pas est laissée */
const KEEP = 300, PARALLEL = 4, TIMEOUT_MS = 15000;
/** au plus tant de balises par réponse, les plus proches */
const LIMIT = 300;

// le nom de chaque réseau, aussi la mention que sa licence demande à côté de la donnée (l'appli : PROVIDERS)
const PROVIDERS: Record<string, string> = {
  'ffvl.fr': 'FFVL', 'openwindmap.org': 'OpenWindMap', 'holfuy.com': 'Holfuy', 'aviationweather.gov': 'METAR',
  'meteoswiss.admin.ch': 'MeteoSuisse', 'meteoswiss.ch': 'MeteoSuisse', 'slf.ch': 'SLF',
  'geosphere.at': 'GeoSphere Austria', 'dwd.de': 'Quelle: Deutscher Wetterdienst', 'provincia.bz.it': 'Provincia di Bolzano',
  'meteotrentino.it': 'Meteotrentino', 'aemet.es': '© AEMET', 'meteofrance.fr': 'Météo-France',
};

interface Raw { _id?: unknown; short?: unknown; alt?: unknown; loc?: { coordinates?: unknown }; status?: unknown; 'pv-name'?: unknown; last?: { _id?: unknown; 'w-dir'?: unknown; 'w-avg'?: unknown; 'w-max'?: unknown } }
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** les balises d'une réponse au format de winds.mobi ; les mesures trop vieilles, les balises en panne et les lignes
 *  mal formées sont laissées */
export function parseStations(json: unknown, nowS: number): Station[] {
  const out: Station[] = [];
  if (!Array.isArray(json)) return out;
  for (const r of json as Raw[]) {
    const c = r?.loc?.coordinates, l = r?.last, t = num(l?._id);
    if (!Array.isArray(c) || num(c[0]) === null || num(c[1]) === null || t === null || nowS - t > MAX_AGE || r.status === 'red') continue;
    const pv = typeof r['pv-name'] === 'string' ? r['pv-name'] : '';
    out.push({
      id: String(r._id ?? ''), n: typeof r.short === 'string' ? r.short : String(r._id ?? ''), p: PROVIDERS[pv] ?? pv,
      lat: c[1] as number, lon: c[0] as number, alt: num(r.alt), t,
      dir: num(l?.['w-dir']), avg: num(l?.['w-avg']), max: num(l?.['w-max']),
    });
  }
  return out;
}

const RAD = Math.PI / 180;
const distM = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) => {
  const x = (b.lon - a.lon) * RAD * Math.cos(((a.lat + b.lat) / 2) * RAD), y = (b.lat - a.lat) * RAD;
  return Math.hypot(x, y) * 6371008.8;
};

/** une même balise publiée deux fois (FFVL et OpenWindMap) : la mesure la plus récente gardée (l'appli : 400 m, 60 m
 *  d'altitude au plus) ; puis les plus proches du centre */
export function merge(lists: Station[][], center: { lat: number; lon: number }): Station[] {
  const all = lists.flat().sort((a, b) => b.t - a.t), out: Station[] = [];
  for (const s of all) if (!out.some(o => distM(o, s) < 400 && !(o.alt !== null && s.alt !== null && Math.abs(o.alt - s.alt) > 60))) out.push(s);
  return out.sort((a, b) => distM(center, a) - distM(center, b)).slice(0, LIMIT);
}

export interface StationsConfig {
  /** l'API de winds.mobi (…/api/2.3/stations/) ; vide = pas lue */
  windsmobi: string;
  /** le serveur de balises au même format (…/stations.php?key=…) ; vide = pas lu */
  server: string;
  /** le User-Agent des demandes : le nom du logiciel, sa version et où joindre l'exploitant */
  ua: string;
}

export class Stations {
  private cache = new Map<string, { at: number; json: string; pending?: Promise<string> }>();
  private running = 0;
  private queue: (() => void)[] = [];
  private serverUrl = '';
  private serverKey = '';
  private cfg: StationsConfig;
  private now: () => number;

  constructor(cfg: StationsConfig, now = () => Date.now()) {
    this.cfg = cfg;
    this.now = now;
    if (cfg.server) {
      // la clé part dans l'en-tête X-WSNav-Key, pas dans l'adresse
      const u = new URL(cfg.server);
      this.serverKey = u.searchParams.get('key') ?? '';
      u.searchParams.delete('key');
      this.serverUrl = u.toString();
    }
  }

  get on() { return !!(this.cfg.windsmobi || this.serverUrl); }

  /** les balises autour de (lat, lon) en JSON : le centre arrondi au quart de degré et le rayon aux 30 km, pour que
   *  les lecteurs d'un même endroit partagent la réponse */
  async near(lat: number, lon: number, km: number): Promise<string> {
    const la = Math.round(lat * 4) / 4, lo = Math.round(lon * 4) / 4;
    const r = Math.min(MAX_KM, Math.max(MIN_KM, Math.ceil(km / 30) * 30));
    const key = `${la},${lo},${r}`, t = this.now();
    const hit = this.cache.get(key);
    if (hit?.pending) return hit.pending;
    if (hit && t - hit.at < CACHE_MS) return hit.json;
    const pending = this.read(la, lo, r).then(json => {
      this.cache.delete(key);
      this.cache.set(key, { at: this.now(), json });
      while (this.cache.size > KEEP) this.cache.delete(this.cache.keys().next().value!);
      return json;
    }, e => { if (hit) this.cache.set(key, { at: hit.at, json: hit.json }); else this.cache.delete(key); throw e; });
    this.cache.set(key, { at: hit?.at ?? 0, json: hit?.json ?? '[]', pending });
    return pending;
  }

  private async read(lat: number, lon: number, km: number): Promise<string> {
    const nowS = Math.floor(this.now() / 1000);
    const lists = await Promise.all([
      this.cfg.windsmobi ? this.get(`${this.cfg.windsmobi}?near-lat=${lat}&near-lon=${lon}&near-distance=${km * 1000}&limit=${LIMIT}`
        + ['short', 'alt', 'loc', 'status', 'pv-name', 'last._id', 'last.w-dir', 'last.w-avg', 'last.w-max'].map(k => '&keys=' + k).join(''), {}) : null,
      this.serverUrl ? this.get(`${this.serverUrl}${this.serverUrl.includes('?') ? '&' : '?'}lat=${lat}&lon=${lon}&r=${km}`, { 'X-WSNav-Key': this.serverKey }) : null,
    ]);
    const ok = lists.filter((l): l is unknown[] => Array.isArray(l));
    if (!ok.length) throw new Error('balises : aucune source ne répond');
    return JSON.stringify(merge(ok.map(l => parseStations(l, nowS)), { lat, lon }));
  }

  /** une source, PARALLEL à la fois au plus ; null quand elle ne répond pas */
  private async get(url: string, headers: Record<string, string>): Promise<unknown> {
    if (this.running >= PARALLEL) await new Promise<void>(ok => this.queue.push(ok));
    this.running++;
    try {
      const r = await fetch(url, { headers: { 'User-Agent': this.cfg.ua, Accept: 'application/json', ...headers }, signal: AbortSignal.timeout(TIMEOUT_MS) });
      return r.ok ? await r.json() : null;
    } catch { return null; } finally {
      this.running--;
      this.queue.shift()?.();
    }
  }
}
