// L'API HTTP : envoi des points, lecture du direct (pour qui ne garde pas de WebSocket ouvert), traces, back-office,
// LiveTrack24 et les fichiers de la carte du back-office. Réponses JSON compressées (gzip) dès 1 Ko quand le client
// le veut : sur une liaison mobile faible chaque octet compte.

import { readFileSync, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { brotliCompressSync, constants as zlibConst, gunzipSync, gzipSync } from 'node:zlib';
import { createHash, timingSafeEqual } from 'node:crypto';
import { Airspaces, MAX_SPAN } from './airspaces.ts';
import { Stations, MIN_KM as STATION_MIN_KM } from './stations.ts';
import { AppData } from './appdata.ts';
import { NotamMap, NOTAM_SPAN } from './notams.ts';
import { AppError } from './apps.ts';
import { parseArea, wire, wireGnd, type BBox, type Fix } from './fix.ts';
import { handleLt24 } from './lt24.ts';
import { parseFriends, type SubState, type Update } from './live.ts';
import { HttpError, profileOf, type Service } from './service.ts';
import { RateLimiter } from './rate.ts';
import { Wind } from './wind.ts';
import { thin } from './store.ts';

export { RateLimiter };

export const VERSION = '0.1.0';
export const PROTOCOL = 1;
const PUBLIC = resolve(import.meta.dirname, '..', 'public');
const MAX_BODY = 4 * 1048576;
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.md': 'text/markdown; charset=utf-8', '.mjs': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json',
};

/** l'adresse du client. Derrière un proxy, la DERNIÈRE de X-Forwarded-For : c'est lui qui l'a écrite ; les premières
 *  viennent du client, qui les choisit (et contournerait ainsi toutes les limites par adresse) */
export const clientIp = (req: IncomingMessage, trustProxy: boolean) =>
  (trustProxy && typeof req.headers['x-forwarded-for'] === 'string' ? req.headers['x-forwarded-for'].split(',').at(-1)!.trim() : '') || req.socket.remoteAddress || '?';

/** comparé sur les empreintes : ni le contenu ni la longueur ne transparaissent dans le temps de réponse */
const eq = (a: string, b: string) => timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());

/** le serveur de cartes des pages (public/lib/basemap.js) : tuiles Protomaps et polices, ceux de l'appli WS Nav */
export const MAPS_ORIGIN = 'https://nav.wesoar.fr';
/** les pages : scripts et feuilles d'ici et du CDN (avec leur empreinte), cartes, relief, obstacles et sites, rien d'autre */
export const cspOf = (...dataUrls: string[]) =>
  "default-src 'none'; script-src 'self' https://unpkg.com; style-src 'self' 'unsafe-inline' https://unpkg.com; img-src 'self' data: blob: https:; font-src 'self' data:; "
  + `connect-src 'self' wss: ${[...new Set([MAPS_ORIGIN, 'https://tiles.mapterhorn.com', ...dataUrls.filter(Boolean).map(u => new URL(u).origin)])].join(' ')}; `
  + "worker-src 'self' blob:; child-src blob:; manifest-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
/** une connexion LiveTrack24 avec mot de passe coûte un scrypt, qui bloque le serveur le temps du calcul */
const LT24_LOGIN_COST = 20;
/** la carte publique est la même pour tous ses lecteurs : calculée et compressée au plus une fois par MAP_CACHE_MS */
const MAP_CACHE_MS = 3000;

export class Api {
  private rate: RateLimiter;
  /** essais de mot de passe du back-office ratés, par IP, et tous ensemble (depuis beaucoup d'adresses) */
  private adminFails: RateLimiter = new RateLimiter(10);
  private adminFailsAll: RateLimiter = new RateLimiter(100);
  /** abonnés WebSocket (pour les statistiques) */
  wsCount: () => number = () => 0;
  /** les cases du vent prévu : une vue large en demande une centaine d'un coup, comptées à part des autres demandes */
  private windRate: RateLimiter = new RateLimiter(1500);
  private mapCache = { at: 0, json: '', gz: null as Buffer | null };

  readonly svc: Service;
  private csp: string;
  /** les espaces aériens des cartes (openAIP), lus par le serveur ; null : AIRSPACES_URL=off */
  airspaces: Airspaces | null;
  /** les données de /data/ (paquets, openAIP, NOTAM, ZSM) ; null : non réglées */
  readonly appData: AppData | null;
  /** les balises météo des cartes (winds.mobi, serveur de balises), lues par le serveur ; null : aucune source réglée */
  stations: Stations | null;
  /** le vent prévu de la carte publique, lu par le serveur ; null : WIND_URL pas réglé */
  wind: Wind | null;
  /** les NOTAM des cartes (relais SOFIA de /data/notam, sur les espaces aériens) ; null : l'un ou l'autre pas réglé */
  notams: NotamMap | null;
  constructor(svc: Service) {
    this.svc = svc; this.rate = new RateLimiter(svc.cfg.rateHttp); this.csp = cspOf(svc.cfg.obstaclesUrl, svc.cfg.sitesUrl);
    this.airspaces = svc.cfg.airspacesUrl ? new Airspaces(join(svc.cfg.dataDir, 'airspaces'), svc.cfg.airspacesUrl) : null;
    this.appData = svc.cfg.appData ? new AppData(svc.cfg.appData) : null;
    const ua = `open-paragliders-network/${VERSION}${svc.cfg.contact ? ` (+${svc.cfg.contact})` : ''}`;
    const st = new Stations({ windsmobi: svc.cfg.stationsWindsmobi, server: svc.cfg.stationsUrl, ua });
    this.wind = svc.cfg.windUrl ? new Wind(svc.cfg.windUrl, ua) : null;
    this.stations = st.on ? st : null;
    const air = this.airspaces, data = this.appData;
    if (air && data?.zsmOn) air.zsm = () => data.publicZsm();
    this.notams = air && data?.notamOn ? new NotamMap((lat, lon, ip) => data.publicNotams(lat, lon, ip), b => air.zonesIn(b)) : null;
  }

  /** nom du logiciel si la clé est bonne ; '' quand le serveur est ouvert (aucune clé réglée) ; null : refusée */
  appOf(key: unknown): string | null {
    return this.svc.apps.open ? '' : this.svc.apps.check(key);
  }
  /** qui ouvre le back-office : son mot de passe (ADMIN_TOKEN), le code d'un accès en lecture (readers.ts, nom de
   *  l'organisme), ou personne (null, compté comme un essai raté) */
  access(token: unknown, ip: string): { admin: true } | { reader: string } | null {
    if (typeof token !== 'string' || !token) return null;
    const t = this.svc.cfg.adminToken;
    if (t && eq(t, token)) return { admin: true };
    const reader = this.svc.readers.check(token);
    if (reader !== null) return { reader };
    this.adminFails.hit(ip);
    this.adminFailsAll.hit('*');
    return null;
  }
  adminLocked(ip: string) { return !this.adminFails.hit(ip, 0) || !this.adminFailsAll.hit('*', 0); }

  async handle(req: IncomingMessage, res: ServerResponse) {
    const ip = clientIp(req, this.svc.cfg.trustProxy);
    const url = new URL(req.url ?? '/', 'http://x');
    const path = url.pathname.replace(/\/+$/, '') || '/';
    try {
      // le back-office ne sert qu'à ses pages : pas de CORS
      if (req.method === 'OPTIONS') return this.send(req, res, 204, '', path.startsWith('/api/v1/admin/') ? NO_CORS : {});
      if (path === '/healthz') return this.json(req, res, 200, { ok: true });
      if (this.svc.ipBanned(ip)) throw new HttpError(403, 'banned');
      // /data/ a ses propres limites (une synchro d'obstacles demande ~160 paquets d'un coup)
      if (this.appData && await this.appData.handle(req, res, path, url.searchParams, ip)) return;
      if (!(path.startsWith('/api/v1/wind/') ? this.windRate : this.rate).hit(ip)) throw new HttpError(429, 'rate-limited', 'trop de requêtes, réessayer dans une minute');
      if (path.startsWith('/api/')) return await this.api(req, res, path, url.searchParams, ip);
      if (this.svc.cfg.lt24 && /^(\/lt24)?\/(client|track)\.php$/.test(path)) {
        if (url.searchParams.has('pass') && !this.rate.hit(ip, LT24_LOGIN_COST)) throw new HttpError(429, 'rate-limited', 'trop de requêtes, réessayer dans une minute');
        return this.send(req, res, 200, handleLt24(this.svc, path, url.searchParams), { 'Content-Type': 'text/plain; charset=utf-8' });
      }
      // la carte publique du jour
      if (path === '/') return this.static(req, res, '/live/index.html');
      if (path === '/docs' && !url.pathname.endsWith('/')) return this.send(req, res, 302, '', { Location: '/docs/' });
      if (path === '/admin' && !url.pathname.endsWith('/')) return this.send(req, res, 302, '', { Location: '/admin/' });
      // la page d'un lien de suivi ; le jeton, lu dans l'adresse par la page, ne part jamais ailleurs (no-referrer)
      if (/^\/p\/[^/]+$/.test(path)) return this.static(req, res, '/track/index.html');
      if (path === '/sos') return this.static(req, res, '/sos/index.html');
      return this.static(req, res, url.pathname);
    } catch (e) {
      if (e instanceof HttpError) return this.json(req, res, e.status, { ok: false, error: e.code, message: e.message });
      // jamais un jeton de lien de suivi dans les journaux
      console.error('[http]', req.method, path.replace(/\/(shared|p)\/[^/]+/, '/$1/…'), e);
      return this.json(req, res, 500, { ok: false, error: 'server-error' });
    }
  }

  private async api(req: IncomingMessage, res: ServerResponse, path: string, q: URLSearchParams, ip: string) {
    const svc = this.svc;
    const m = req.method ?? 'GET';
    // le back-office
    if (path.startsWith('/api/v1/admin/')) {
      if (this.adminLocked(ip)) throw new HttpError(429, 'too-many-failures', 'trop d’essais, réessayer dans une minute');
      const auth = req.headers.authorization ?? '';
      const who = this.access(auth.startsWith('Bearer ') ? auth.slice(7) : '', ip);
      if (!who) throw new HttpError(401, 'admin-required');
      const sub = path.slice('/api/v1/admin/'.length);
      try {
        const out = 'reader' in who ? this.reader(m, sub, q, who.reader) : await this.admin(req, m, sub, q, ip);
        return this.send(req, res, 200, JSON.stringify(out), { 'Content-Type': 'application/json; charset=utf-8', ...NO_CORS });
      } catch (e) {
        if (e instanceof AppError) throw new HttpError(400, e.code, e.message);
        throw e;
      }
    }
    if (path === '/api/v1' && m === 'GET') return this.json(req, res, 200, this.info());
    // un lien de suivi : le jeton suffit, ses lecteurs (les proches du pilote) n'ont pas de clé de logiciel
    const sm = /^\/api\/v1\/shared\/([^/]+)$/.exec(path);
    if (m === 'GET' && sm) return this.json(req, res, 200, svc.shared(sm[1], q.get('since')));
    // ses notifications : la clé du serveur, puis l'abonnement du navigateur à ce lien
    if (m === 'GET' && path === '/api/v1/push') return this.json(req, res, 200, { key: svc.push.publicKey, ...(svc.cfg.privacyUrl ? { privacy: svc.cfg.privacyUrl } : {}) });
    const nm = /^\/api\/v1\/shared\/([^/]+)\/push$/.exec(path);
    if (m === 'POST' && nm) {
      svc.push.origin(`https://${req.headers.host ?? ''}`);
      return this.json(req, res, 200, svc.pushLink(nm[1], await readJson(req)));
    }
    // les pilotes qui ont dit « posé pas OK » : public, pour que tout le monde puisse les voir
    if (m === 'GET' && path === '/api/v1/sos') return this.json(req, res, 200, svc.sosList());
    // la carte publique : sans clé, comme XContest Live ; un pilote qui l'a refusée (profil public: false) n'y est pas
    if (m === 'GET' && path === '/api/v1/map') return this.mapList(req, res);
    const mm = /^\/api\/v1\/map\/(\d+)$/.exec(path);
    if (m === 'GET' && mm) return this.json(req, res, 200, svc.mapPilot(Number(mm[1]), q.get('since')));
    // les espaces aériens d'une vue, pour les cartes du serveur (openAIP, lu par le serveur : pas de CORS chez eux)
    if (m === 'GET' && path === '/api/v1/airspaces') return this.airspaceList(req, res, q);
    // les NOTAM d'une vue (SOFIA, lus par le serveur) et ce qu'ils changent aux espaces aériens de cette vue
    if (m === 'GET' && path === '/api/v1/notams') return this.notamList(req, res, q, ip);
    // les balises météo autour d'un point, pour les cartes du serveur (lues par le serveur, gardées CACHE_MS)
    if (m === 'GET' && path === '/api/v1/stations') return this.stationList(req, res, q);
    // le vent prévu de la carte publique (wind.ts)
    if (m === 'GET' && (path === '/api/v1/wind' || path.startsWith('/api/v1/wind/'))) return this.windData(req, res, path);
    // X-WSNav-Key : l'en-tête des autres serveurs WeSoar (src/core/services.ts de WS Nav, keyedRequest)
    const app = this.appOf(req.headers['x-app-key'] ?? req.headers['x-wsnav-key'] ?? q.get('key'));
    if (app === null) throw new HttpError(401, 'app-key-required', 'clé de logiciel absente ou inconnue (en-tête X-App-Key)');
    svc.apps.count(app, Math.floor(svc.now()));

    if (m === 'POST' && path === '/api/v1/points') {
      const body = await readJson(req), r = svc.ingest(body, ip);
      svc.apps.count(app, Math.floor(svc.now()), r.stored);
      return this.json(req, res, 200, r);
    }
    if (m === 'POST' && path === '/api/v1/pilot') {
      const body = await readJson(req);
      const p = svc.authDevice(body, { create: true, ip });
      return this.json(req, res, 200, { ok: true, pilot: String(p.pid), p: svc.updateProfile(p, body.pilot, body.app) });
    }
    if (m === 'POST' && path === '/api/v1/status') {
      return this.json(req, res, 200, svc.setStatus(await readJson(req), ip));
    }
    if (m === 'POST' && path === '/api/v1/share') {
      return this.json(req, res, 200, svc.share(await readJson(req), ip));
    }
    if (m === 'POST' && path === '/api/v1/forget') {
      svc.forget(await readJson(req));
      return this.json(req, res, 200, { ok: true });
    }
    if (m === 'GET' && (path === '/api/v1/live' || path === '/api/v1/live.geojson')) {
      const u = this.liveQuery(q);
      return this.json(req, res, 200, path.endsWith('.geojson') ? toGeoJson(svc, u) : u);
    }
    // retrouver un pilote par son nom, même s'il ne vole pas (ajouter un ami) : profil, sans position
    if (m === 'GET' && path === '/api/v1/pilots') return this.json(req, res, 200, svc.searchPilots(q.get('q') ?? ''));
    const pm = /^\/api\/v1\/pilots\/(\d+)(\/track)?$/.exec(path);
    if (m === 'GET' && pm) {
      // seulement un pilote qui partage en ce moment et n'a pas refusé la carte publique : sinon, comme inconnu
      const pid = Number(pm[1]), p = svc.live.pilots.get(pid);
      if (!p || !svc.sharing(pid)) throw new HttpError(404, 'unknown-pilot');
      const last = svc.live.last(pid) ?? svc.store.lastFix(pid);
      if (!pm[2]) return this.json(req, res, 200, { id: pm[1], p: p.profile, last: last ? wire(last) : null });
      const { from, to, step } = window(q, svc.now(), svc.cfg.retentionH);
      return this.json(req, res, 200, { id: pm[1], p: p.profile, pts: svc.store.track(pid, from, to, 100000, step).map(wire) });
    }
    throw new HttpError(404, 'not-found');
  }

  /** la carte publique, depuis la mémoire de MAP_CACHE_MS, déjà compressée */
  private mapList(req: IncomingMessage, res: ServerResponse) {
    const c = this.mapCache, now = Date.now();
    if (now - c.at > MAP_CACHE_MS) { c.at = now; c.json = JSON.stringify(this.svc.mapList()); c.gz = null; }
    const h: Record<string, string> = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Access-Control-Allow-Origin': '*' };
    let data: Buffer = Buffer.from(c.json);
    if (data.length > 1024 && /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))) {
      data = c.gz ??= gzipSync(data, { level: 6 });
      h['Content-Encoding'] = 'gzip';
      h.Vary = 'Accept-Encoding';
    }
    h['Content-Length'] = String(data.length);
    res.writeHead(200, h);
    res.end(data);
  }

  /** GET /api/v1/airspaces?bbox=ouest,sud,est,nord : les zones de la vue en GeoJSON, MAX_SPAN° de côté au plus */
  private async airspaceList(req: IncomingMessage, res: ServerResponse, q: URLSearchParams) {
    if (!this.airspaces) throw new HttpError(404, 'not-found');
    const b = parseArea(q.get('bbox') ?? '');
    const a = b && b !== 'invalid' ? await this.airspaces.geojson(b) : null;
    if (!a) throw new HttpError(400, 'bad-bbox', `bbox=ouest,sud,est,nord, ${MAX_SPAN}° de côté au plus`);
    const h: Record<string, string> = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': a.complete ? 'public, max-age=600' : 'no-store', 'X-Content-Type-Options': 'nosniff', 'Access-Control-Allow-Origin': '*' };
    let data: Buffer = Buffer.from(a.json);
    if (a.gz && /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))) {
      data = a.gz;
      h['Content-Encoding'] = 'gzip';
      h.Vary = 'Accept-Encoding';
    }
    h['Content-Length'] = String(data.length);
    res.writeHead(200, h);
    res.end(data);
  }

  /** GET /api/v1/notams?bbox=ouest,sud,est,nord : NOTAM_SPAN° de côté au plus */
  private async notamList(req: IncomingMessage, res: ServerResponse, q: URLSearchParams, ip: string) {
    if (!this.notams) throw new HttpError(404, 'not-found');
    const b = parseArea(q.get('bbox') ?? '');
    const a = b && b !== 'invalid' ? await this.notams.view(b, ip) : null;
    if (!a) throw new HttpError(400, 'bad-bbox', `bbox=ouest,sud,est,nord, ${NOTAM_SPAN[0]}° × ${NOTAM_SPAN[1]}° au plus`);
    const h: Record<string, string> = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': a.complete ? 'public, max-age=300' : 'no-store', 'X-Content-Type-Options': 'nosniff', 'Access-Control-Allow-Origin': '*' };
    let data: Buffer = Buffer.from(a.json);
    if (a.gz && /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))) {
      data = a.gz;
      h['Content-Encoding'] = 'gzip';
      h.Vary = 'Accept-Encoding';
    }
    h['Content-Length'] = String(data.length);
    res.writeHead(200, h);
    res.end(data);
  }

  /** GET /api/v1/stations?lat=&lon=&r= : les balises météo à moins de r km (60 à 150), les plus proches d'abord */
  private async stationList(req: IncomingMessage, res: ServerResponse, q: URLSearchParams) {
    if (!this.stations) throw new HttpError(404, 'not-found');
    const lat = Number(q.get('lat')), lon = Number(q.get('lon')), r = Number(q.get('r') ?? STATION_MIN_KM);
    if (!(Math.abs(lat) <= 85 && Math.abs(lon) <= 180 && r > 0) || q.get('lat') === null || q.get('lon') === null) throw new HttpError(400, 'bad-query', 'lat=…&lon=…&r=km');
    let json: string;
    try { json = await this.stations.near(lat, lon, r); } catch { throw new HttpError(503, 'stations-down', 'aucune source de balises ne répond'); }
    const h: Record<string, string> = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=120', 'X-Content-Type-Options': 'nosniff', 'Access-Control-Allow-Origin': '*' };
    let data = Buffer.from(json);
    if (data.length > 2048 && /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))) {
      data = gzipSync(data);
      h['Content-Encoding'] = 'gzip';
      h.Vary = 'Accept-Encoding';
    }
    h['Content-Length'] = String(data.length);
    res.writeHead(200, h);
    res.end(data);
  }

  /** GET /api/v1/wind : l'index ; /api/v1/wind/<calcul>/<jour>/<hauteur>/<ligne>/<colonne> : une case, toujours compressée */
  private async windData(req: IncomingMessage, res: ServerResponse, path: string) {
    if (!this.wind) throw new HttpError(404, 'not-found');
    const down = () => new HttpError(503, 'wind-down', 'le vent prévu ne répond pas');
    if (path === '/api/v1/wind') {
      const json = await this.wind.index().catch(() => { throw down(); });
      return this.send(req, res, 200, json, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=300' });
    }
    const a = /^\/api\/v1\/wind\/([\w-]{1,40})\/(\d{1,3})\/(\d{1,3})\/(\d{1,3})\/(\d{1,3})$/.exec(path);
    if (!a) throw new HttpError(404, 'not-found');
    const gz = await this.wind.cell(a[1], +a[2], +a[3], +a[4], +a[5]).catch(() => { throw down(); });
    if (gz === undefined) throw new HttpError(404, 'not-found');
    const keep = { 'Cache-Control': 'public, max-age=86400, immutable', 'X-Content-Type-Options': 'nosniff' };
    if (!gz) { res.writeHead(204, keep); res.end(); return; }
    // tous les navigateurs lisent gzip
    res.writeHead(200, { ...keep, 'Content-Type': 'application/octet-stream', 'Content-Encoding': 'gzip', 'Content-Length': String(gz.length) });
    res.end(gz);
  }

  info() {
    const c = this.svc.cfg;
    return {
      name: 'open-paragliders-network', version: VERSION, protocol: PROTOCOL, contact: c.contact, now: Math.floor(this.svc.now()),
      retentionH: c.retentionH, liveWindowS: c.liveWindowMin * 60, minEvery: c.minEvery, defaultEvery: c.defaultEvery,
      defaultTrailS: c.defaultTrailS, maxBatch: c.maxBatch, appKeyRequired: !this.svc.apps.open, lt24: c.lt24,
      ...(c.legalUrl ? { legal: c.legalUrl } : {}), ...(c.privacyUrl ? { privacy: c.privacyUrl } : {}),
      ...(c.obstaclesUrl ? { obstacles: c.obstaclesUrl } : {}), ...(c.sitesUrl ? { sites: c.sitesUrl } : {}), ...(this.stations ? { stations: true } : {}), ...(this.airspaces ? { airspaces: true } : {}), ...(this.notams ? { notams: true } : {}), ...(this.wind ? { wind: true } : {}),
    };
  }

  /** GET /api/v1/live : sans `since`, une image ; avec, ce qui est arrivé depuis */
  liveQuery(q: URLSearchParams, admin = false): Update {
    const svc = this.svc;
    const area = parseArea(q.get('bbox') ?? undefined, q.get('center') ?? undefined, q.get('radius') ?? undefined);
    if (area === 'invalid') throw new HttpError(400, 'bad-area', 'bbox=ouest,sud,est,nord ou center=lat,lon&radius=km');
    const sub = newSub(svc, area, q.get('trail'), q.get('maxAge'), admin, q.get('friends'));
    const since = q.get('since');
    const nowS = Math.floor(svc.now());
    if (since !== null && since !== '' && svc.live.resumable(Number(since))) {
      sub.cursor = Number(since);
      return svc.live.collect(sub, nowS, { snapshot: true, infer: true });
    }
    const u = svc.live.collect(sub, nowS, { snapshot: true });
    return since !== null && since !== '' ? { ...u, reset: true } : u;
  }

  private async admin(req: IncomingMessage, m: string, path: string, q: URLSearchParams, ip: string) {
    const svc = this.svc, nowS = Math.floor(svc.now());
    const note = (action: string, detail = '') => svc.store.log(nowS, ip, action, detail);
    if (path === 'apps' && m === 'GET') return svc.apps.list();
    if (path === 'apps' && m === 'POST') { const r = svc.apps.add(await readJson(req), nowS); note('logiciel ajouté', r.name); return r; }
    const am = /^apps\/(\d+)\/(rotate|revoke|restore|update|delete)$/.exec(path);
    if (am && m === 'POST') {
      const id = Number(am[1]), body = await readJson(req);
      switch (am[2]) {
        case 'rotate': { const r = svc.apps.rotate(id, nowS); svc.onDropApp?.(r.name); note('clé renouvelée', r.name); return r; }
        case 'revoke': { const name = svc.apps.setRevoked(id, true); svc.onDropApp?.(name); note('logiciel révoqué', name); return { ok: true }; }
        case 'restore': note('logiciel rétabli', svc.apps.setRevoked(id, false)); return { ok: true };
        case 'update': svc.apps.update(id, body); return { ok: true };
        default: { const name = svc.apps.remove(id); svc.onDropApp?.(name); note('logiciel supprimé', name); return { ok: true }; }
      }
    }
    // les accès en lecture (un code par organisme)
    if (path === 'readers' && m === 'GET') return svc.readers.list();
    if (path === 'readers' && m === 'POST') { const r = svc.readers.add(await readJson(req), nowS); note('accès en lecture créé', r.name); return r; }
    const rm = /^readers\/(\d+)\/(rotate|revoke|restore|delete)$/.exec(path);
    if (rm && m === 'POST') {
      const id = Number(rm[1]);
      switch (rm[2]) {
        case 'rotate': { const r = svc.readers.rotate(id, nowS); svc.onDropReader?.(r.name); note('code de lecture renouvelé', r.name); return r; }
        case 'revoke': { const name = svc.readers.setRevoked(id, true); svc.onDropReader?.(name); note('accès en lecture retiré', name); return { ok: true }; }
        case 'restore': note('accès en lecture rétabli', svc.readers.setRevoked(id, false)); return { ok: true };
        default: { const name = svc.readers.remove(id); svc.onDropReader?.(name); note('accès en lecture supprimé', name); return { ok: true }; }
      }
    }
    if (path === 'bans' && m === 'GET') return { bans: svc.bans() };
    if (path === 'bans/lift' && m === 'POST') {
      const body = await readJson(req), value = String(body.value ?? '');
      if (body.kind === 'ip') svc.unbanIp(value); else svc.unbanDevice(value);
      note('bannissement levé', String(body.kind));
      return { ok: true };
    }
    if (path === 'audit' && m === 'GET') return { audit: svc.store.journal() };
    if (m === 'GET' && path === 'stats') {
      const c = svc.store.count();
      return {
        ...this.info(), points: c.n, oldest: c.t0, dbBytes: svc.store.fileBytes(), usedBytes: svc.store.usedBytes(),
        maxDbBytes: svc.cfg.maxDbMb * 1048576, freeDisk: Number.isFinite(svc.freeDisk()) ? svc.freeDisk() : null,
        memory: svc.live.stats(), clients: this.wsCount(), maintenance: svc.lastMaintenance, uptime: Math.round(process.uptime()),
      };
    }
    // qui est au sol (à pied, en voiture) selon son logiciel ; avec since (numéro, gseq de tracks) : ses points au sol
    // arrivés depuis, que le direct n'envoie pas (ils sont privés), avec le profil de chaque pilote
    if (m === 'GET' && path === 'ground') {
      const since = Number(q.get('since') ?? NaN);
      if (!Number.isFinite(since)) return { ground: svc.dayMap.grounded() };
      const fixes = svc.store.groundAfter(since), byPid = new Map<number, Fix[]>();
      for (const f of fixes) { const g = byPid.get(f.pid); if (g) g.push(f); else byPid.set(f.pid, [f]); }
      const pilots = [];
      for (const [pid, fs] of byPid) {
        const p = svc.live.pilots.get(pid);
        if (p) pilots.push({ id: String(pid), p: p.profile, ...(p.blocked ? { blocked: true } : {}), pts: fs.sort((a, b) => a.ts - b.ts).map(wireGnd) });
      }
      return { ground: svc.dayMap.grounded(), gseq: fixes.length ? fixes[fixes.length - 1].seq : since, pilots };
    }
    if (m === 'GET' && path === 'tracks') {
      // toutes les traces d'une période, allégées pour la carte, points au sol compris (8e valeur 1) ; seq : pour
      // suivre la suite en direct (since) ; gseq : la suite des points au sol, que le direct n'envoie pas (ground?since)
      const { from, to, step } = window(q, svc.now(), svc.cfg.retentionH);
      const seq = svc.live.seq, gseq = svc.store.maxSeq();
      const tracks = svc.store.tracks(from, to, step || Math.max(1, Math.round((to - from) / 2000)), 1_000_000, true);
      const pilots = [];
      for (const [pid, fixes] of tracks) {
        const p = svc.live.pilots.get(pid);
        if (p) pilots.push({ id: String(pid), p: p.profile, ...(p.blocked ? { blocked: true } : {}), pts: fixes.map(wireGnd) });
      }
      return { seq, gseq, now: Math.floor(svc.now()), from, to, pilots };
    }
    if (m === 'GET' && path === 'pilots') {
      const { from, to } = window(q, svc.now(), svc.cfg.retentionH);
      const stats = new Map(svc.store.stats(from, to, true).map(s => [s.pid, s]));
      return {
        pilots: svc.store.allPilots().map(p => {
          const s = stats.get(p.pid), last = s ? svc.store.lastFix(p.pid, true) : svc.live.last(p.pid);
          return { id: String(p.pid), device: p.device, p: profileOf(p), ...svc.deviceOf(p.pid), blocked: p.blocked, created: p.created, seen: p.seen, n: s?.n ?? 0, t0: s?.t0 ?? null, t1: s?.t1 ?? null, last: last ? wire(last) : null };
        }),
      };
    }
    const tm = /^track\/(\d+)$/.exec(path);
    if (m === 'GET' && tm) {
      const { from, to, step } = window(q, svc.now(), svc.cfg.retentionH);
      const p = svc.live.pilots.get(Number(tm[1]));
      if (!p) throw new HttpError(404, 'unknown-pilot');
      return { id: tm[1], p: p.profile, pts: thin(svc.store.track(p.pid, from, to, 500000, 0, true), step).map(wireGnd) };
    }
    const pm = /^pilots\/(\d+)\/(block|delete|profile|clear|ban-ip)$/.exec(path);
    if (m === 'POST' && pm) {
      const pid = Number(pm[1]), body = await readJson(req);
      if (pm[2] === 'block') { svc.block(pid, body.blocked !== false, typeof body.reason === 'string' ? body.reason : ''); note(body.blocked !== false ? 'pilote banni' : 'pilote rétabli', pm[1]); }
      else if (pm[2] === 'delete') { svc.remove(pid); note('pilote effacé', pm[1]); }
      else if (pm[2] === 'clear') { svc.clearStatus(pid); note('état retiré', pm[1]); }
      else if (pm[2] === 'ban-ip') { svc.banIp(pid, typeof body.reason === 'string' ? body.reason : ''); note('adresse bannie 24 h', pm[1]); }
      else {
        const p = svc.store.pilotById(pid);
        if (!p) throw new HttpError(404, 'unknown-pilot');
        svc.updateProfile(p, body.pilot);
      }
      return { ok: true };
    }
    throw new HttpError(404, 'not-found');
  }

  /**
   * le back-office en lecture seule (un organisme, readers.ts) : les vols de tout l'historique, pilotes cachés de la
   * carte publique compris (choix de WeSoar, 10/12/2026 : « Vols + pilotes cachés »). Jamais les points au sol (privés :
   * domicile, voiture), ni les identifiants d'appareil, ni les pilotes bloqués ; aucune action
   */
  private reader(m: string, path: string, q: URLSearchParams, name: string) {
    const svc = this.svc;
    svc.readers.count(name, Math.floor(svc.now()));
    if (m !== 'GET') throw new HttpError(403, 'read-only', 'accès en lecture seule');
    const shown = (pid: number) => { const p = svc.live.pilots.get(pid); return p && !p.blocked ? p : null; };
    if (path === 'stats') return { reader: name, retentionH: svc.cfg.retentionH, memory: { live: svc.live.stats().live } };
    if (path === 'tracks') {
      const { from, to, step } = window(q, svc.now(), svc.cfg.retentionH);
      const tracks = svc.store.tracks(from, to, step || Math.max(1, Math.round((to - from) / 2000)));
      const pilots = [];
      for (const [pid, fixes] of tracks) { const p = shown(pid); if (p) pilots.push({ id: String(pid), p: p.profile, pts: fixes.map(wire) }); }
      return { seq: svc.live.seq, now: Math.floor(svc.now()), from, to, pilots };
    }
    if (path === 'pilots') {
      const { from, to } = window(q, svc.now(), svc.cfg.retentionH);
      const pilots = [];
      for (const s of svc.store.stats(from, to)) {
        const p = shown(s.pid), last = p && svc.store.lastFix(s.pid);
        if (p) pilots.push({ id: String(s.pid), p: p.profile, ...svc.deviceOf(s.pid), n: s.n, t0: s.t0, t1: s.t1, last: last ? wire(last) : null });
      }
      return { pilots };
    }
    const tm = /^track\/(\d+)$/.exec(path);
    if (tm) {
      const { from, to, step } = window(q, svc.now(), svc.cfg.retentionH);
      const p = shown(Number(tm[1]));
      if (!p) throw new HttpError(404, 'unknown-pilot');
      return { id: tm[1], p: p.profile, pts: thin(svc.store.track(p.pid, from, to, 500000), step).map(wire) };
    }
    throw new HttpError(403, 'read-only', 'accès en lecture seule');
  }

  /** les fichiers des pages, lus et compressés une fois (gzip et brotli), relus quand ils changent sur le disque */
  private files = new Map<string, StaticFile>();

  /** les pages et leurs scripts : depuis la mémoire, compressés d'avance, avec leur empreinte (ETag) pour qu'un
   *  navigateur qui les a déjà reçoive un 304 sans corps. Ceux de public/vendor/ (un dossier par version) sont gardés
   *  un an par le navigateur sans redemander ; les autres sont revérifiés à chaque visite (304 quand rien n'a changé),
   *  pour qu'une nouvelle version arrive tout de suite */
  private static(req: IncomingMessage, res: ServerResponse, pathname: string) {
    let rel: string;
    try { rel = normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, ''); } catch { throw new HttpError(400, 'bad-path'); }
    let file = join(PUBLIC, rel);
    if (file !== PUBLIC && !file.startsWith(PUBLIC + sep)) throw new HttpError(404, 'not-found');
    let st = statSync(file, { throwIfNoEntry: false });
    if (st?.isDirectory()) { file = join(file, 'index.html'); st = statSync(file, { throwIfNoEntry: false }); }
    if (!st?.isFile()) throw new HttpError(404, 'not-found');
    let f = this.files.get(file);
    if (!f || f.mtime !== st.mtimeMs || f.size !== st.size) {
      const raw = readFileSync(file), type = MIME[extname(file)] ?? 'application/octet-stream';
      const pack = /^(text\/|application\/(javascript|json|manifest)|image\/svg)/.test(type) && raw.length > 512;
      f = {
        mtime: st.mtimeMs, size: st.size, type, raw,
        gz: pack ? gzipSync(raw, { level: 9 }) : null,
        br: pack ? brotliCompressSync(raw, { params: { [zlibConst.BROTLI_PARAM_QUALITY]: 9, [zlibConst.BROTLI_PARAM_SIZE_HINT]: raw.length } }) : null,
        etag: '"' + createHash('sha256').update(raw).digest('base64url').slice(0, 22) + '"',
      };
      this.files.set(file, f);
    }
    const vendor = file.startsWith(join(PUBLIC, 'vendor') + sep);
    const h: Record<string, string> = {
      'Content-Type': f.type, ETag: f.etag, Vary: 'Accept-Encoding',
      'Cache-Control': vendor ? 'public, max-age=31536000, immutable' : 'no-cache',
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY', 'X-Robots-Tag': 'noindex, nofollow',
      ...(extname(file) === '.html' ? { 'Content-Security-Policy': this.csp } : {}),
    };
    if (String(req.headers['if-none-match'] ?? '').split(/\s*,\s*/).includes(f.etag)) { res.writeHead(304, h); res.end(); return; }
    const acc = String(req.headers['accept-encoding'] ?? '');
    let body = f.raw;
    if (f.br && /\bbr\b/.test(acc)) { body = f.br; h['Content-Encoding'] = 'br'; }
    else if (f.gz && /\bgzip\b/.test(acc)) { body = f.gz; h['Content-Encoding'] = 'gzip'; }
    h['Content-Length'] = String(body.length);
    res.writeHead(200, h);
    res.end(req.method === 'HEAD' ? undefined : body);
  }

  json(req: IncomingMessage, res: ServerResponse, status: number, body: unknown) {
    return this.send(req, res, status, JSON.stringify(body), { 'Content-Type': 'application/json; charset=utf-8' });
  }

  send(req: IncomingMessage, res: ServerResponse, status: number, body: string, headers: Record<string, string> = {}) {
    const h: Record<string, string> = {
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Content-Encoding, X-App-Key, X-WSNav-Key, Authorization', 'Access-Control-Max-Age': '86400',
      ...headers,
    };
    for (const k of Object.keys(h)) if (!h[k] && k.startsWith('Access-Control')) delete h[k];
    let data: Buffer = Buffer.from(body);
    if (data.length > 1024 && /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))) {
      data = gzipSync(data, { level: 5 });
      h['Content-Encoding'] = 'gzip';
      h.Vary = 'Accept-Encoding';
    }
    h['Content-Length'] = String(data.length);
    res.writeHead(status, h);
    res.end(data);
  }
}

interface StaticFile { mtime: number; size: number; type: string; raw: Buffer; gz: Buffer | null; br: Buffer | null; etag: string }

const NO_CORS = { 'Access-Control-Allow-Origin': '', 'Access-Control-Allow-Methods': '', 'Access-Control-Allow-Headers': '', 'Access-Control-Max-Age': '' };

/** un abonnement sans état (requête HTTP) */
/** `reader` : un accès en lecture au back-office, tout comme lui (full) sauf les pilotes bloqués */
export function newSub(svc: Service, bbox: BBox | null, trail: unknown, maxAge: unknown, admin: boolean, friends?: unknown, reader = false): SubState {
  const w = svc.live.windowS;
  const n = (v: unknown, d: number) => { const x = Number(v); return v !== null && v !== undefined && v !== '' && Number.isFinite(x) ? Math.min(w, Math.max(0, x)) : d; };
  return { bbox, trailS: n(trail, Math.min(w, svc.cfg.defaultTrailS)), maxAgeS: n(maxAge, w), cursor: svc.live.seq, known: new Map(), admin, full: admin || reader, friends: parseFriends(friends) };
}

/** période demandée : from / to (s) dans l'historique, step : un point par step s */
function window(q: URLSearchParams, nowS: number, retentionH: number) {
  const n = (k: string) => { const v = q.get(k); return v !== null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null; };
  const to = Math.min(Math.floor(nowS) + 120, n('to') ?? Math.floor(nowS) + 120);
  const from = Math.max(Math.floor(nowS) - retentionH * 3600, n('from') ?? 0);
  return { from, to, step: Math.max(0, Math.min(3600, n('step') ?? 0)) };
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY) throw new HttpError(413, 'body-too-large');
    chunks.push(c as Buffer);
  }
  let buf = Buffer.concat(chunks);
  if (/gzip/i.test(String(req.headers['content-encoding'] ?? ''))) {
    try { buf = gunzipSync(buf, { maxOutputLength: MAX_BODY * 4 }); } catch { throw new HttpError(400, 'bad-gzip'); }
  }
  if (!buf.length) return {};
  try {
    const v = JSON.parse(buf.toString('utf8'));
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error();
    return v;
  } catch { throw new HttpError(400, 'bad-json', 'objet JSON attendu'); }
}

/** le direct en GeoJSON : la trace (LineString) et la dernière position (Point) de chaque pilote */
export function toGeoJson(svc: Service, u: Update) {
  const features: unknown[] = [];
  for (const x of u.pilots) {
    const p = svc.live.pilots.get(Number(x.id));
    if (!p || !x.pts?.length) continue;
    const pts = x.trail ? x.pts : svc.live.trail(p, u.now, svc.live.windowS).map(wire);
    const last = pts[pts.length - 1];
    const props = { id: x.id, ...p.profile, name: [p.profile.first, p.profile.last].filter(Boolean).join(' ') };
    if (pts.length > 1) features.push({ type: 'Feature', properties: { ...props, kind: 'track' }, geometry: { type: 'LineString', coordinates: pts.map(f => [f[2], f[1], f[3] ?? 0]) } });
    features.push({
      type: 'Feature', properties: { ...props, kind: 'position', t: last[0], alt: last[3], spd: last[4], crs: last[5], vz: last[6] },
      geometry: { type: 'Point', coordinates: [last[2], last[1], last[3] ?? 0] },
    });
  }
  return { type: 'FeatureCollection', seq: u.seq, now: u.now, features };
}
