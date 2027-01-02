// Réglages du serveur, tous par variables d'environnement (voir README.md, « Configuration »).

import { join } from 'node:path';
import type { AppDataConfig } from './appdata.ts';

export interface AppKey { name: string; key: string }

export interface Config {
  port: number;
  host: string;
  /** dossier de la base SQLite (live.db) */
  dataDir: string;
  /** historique gardé (h) : un point plus vieux est effacé */
  retentionH: number;
  /** place maximale de la base (Mo) : au-delà, les plus vieux points sont réécrits */
  maxDbMb: number;
  /** place libre minimale sur le disque (Mo) : en dessous, idem, et la base rend de la place au disque */
  minFreeMb: number;
  /** fenêtre des points gardés en mémoire (min) : traces envoyées en direct, reprise après une coupure */
  liveWindowMin: number;
  /** période d'envoi la plus courte permise aux abonnés (s) */
  minEvery: number;
  /** période d'envoi par défaut (s) */
  defaultEvery: number;
  /** trace envoyée par défaut avec un pilote vu pour la première fois (s) */
  defaultTrailS: number;
  /** clés des logiciels fixées par l'environnement ; les autres se gèrent au back-office (apps.ts). Aucune = serveur ouvert (développement) */
  appKeys: AppKey[];
  /** mot de passe du back-office ; vide = back-office fermé */
  adminToken: string;
  /** où demander une clé de logiciel : public, dans GET /api/v1 */
  contact: string;
  /** compatibilité LiveTrack24 (XCSoar, LK8000…) */
  lt24: boolean;
  /** derrière un proxy (Caddy, nginx) : l'IP du client est prise dans X-Forwarded-For */
  trustProxy: boolean;
  /** un pilote sans aucun point depuis ce délai est oublié (profil et identifiant d'appareil) (jours) */
  pilotTtlDays: number;
  /** requêtes HTTP par IP et par minute */
  rateHttp: number;
  /** connexions WebSocket simultanées par IP */
  maxWsPerIp: number;
  /** points par envoi */
  maxBatch: number;
  /** appareils nouveaux par IP et par minute */
  rateNewDevice: number;
  /** messages WebSocket par connexion et par minute */
  maxWsPerMin: number;
  /** notifications d'un lien de suivi (Web Push) : clés VAPID en base64url, vides = tirées une fois et gardées dans la
   *  base ; qui joindre (mailto: ou https:), vide = CONTACT s'il s'y prête, sinon l'adresse du serveur */
  vapidPublic: string;
  vapidPrivate: string;
  vapidSubject: string;
  /** la politique de confidentialité de l'exploitant, liée par la barre des notifications d'un lien de suivi ; vide = pas de lien */
  privacyUrl: string;
  /** les mentions légales de l'exploitant (qui publie les pages publiques, son hébergeur) ; vide = pas de lien */
  legalUrl: string;
  /** les paquets d'obstacles aériens par carré de 1° (ceux de l'appli WS Nav), dessinés sur la carte publique ; vide = pas d'obstacles */
  obstaclesUrl: string;
  /** les paquets de décollages et d'atterrissages de vol libre par carré de 1° (ceux de l'appli WS Nav), dessinés sur la carte publique et le lien de suivi ; vide = aucun */
  sitesUrl: string;
  /** les balises météo des cartes : l'API de winds.mobi (STATIONS_WINDSMOBI=1, avec leur accord) ; vide = pas lue */
  stationsWindsmobi: string;
  /** les balises météo des cartes : un serveur de balises au format de winds.mobi (…/stations.php?key=…) ; vide = aucun */
  stationsUrl: string;
  /** le vent prévu de la carte publique : le serveur de vent de WS Nav (…/wind.php?key=…) ; vide = pas de bouton */
  windUrl: string;
  /** les fichiers OpenAIR par pays d'openAIP, que le serveur lit pour les espaces aériens de ses cartes ; vide = aucun */
  airspacesUrl: string;
  /** les données servies sous /data/ (appdata.ts) : paquets d'obstacles, copie d'openAIP, relais NOTAM et ZSM ; null = aucune */
  appData: AppDataConfig | null;
}

/** les paquets d'obstacles de WeSoar : OpenStreetMap du monde entier et l'OFAC en Suisse, refaits chaque semaine, CORS ouvert */
export const OBSTACLES_URL = 'https://nav.wesoar.fr/obstacles/cells/';
/** les paquets de décollages et d'atterrissages de WeSoar (OpenStreetMap), ceux de l'appli WS Nav, refaits chaque semaine,
 *  CORS ouvert ; un serveur qui les sert lui-même sous /data/sites/ (PACKS_DIR) le dit par SITES_URL */
export const SITES_URL = 'https://nav.wesoar.fr/sites/cells/';
/** l'API des balises de winds.mobi, lue seulement avec STATIONS_WINDSMOBI=1 (il faut leur accord) */
export const WINDSMOBI_URL = 'https://winds.mobi/api/2.3/stations/';
/** les exports par pays d'openAIP (fr_asp_v2.txt…), refaits chaque jour ; CC BY-NC 4.0 */
export const AIRSPACES_URL = 'https://storage.openaip.net/openaip-system-exports/';

const num = (env: NodeJS.ProcessEnv, k: string, d: number, min = -Infinity, max = Infinity) => {
  const v = env[k];
  if (v === undefined || v.trim() === '') return d;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`${k} : nombre attendu, reçu « ${v} »`);
  return Math.min(max, Math.max(min, n));
};
const bool = (env: NodeJS.ProcessEnv, k: string, d: boolean) => {
  const v = env[k]?.trim().toLowerCase();
  return v === undefined || v === '' ? d : ['1', 'true', 'yes', 'oui', 'on'].includes(v);
};

/** APP_KEYS="wsnav:clé1,xcsoar:clé2" (ou une clé seule, nommée « app ») */
export function parseKeys(s: string | undefined): AppKey[] {
  if (!s) return [];
  return s.split(',').map(x => x.trim()).filter(Boolean).map((x, i) => {
    const at = x.indexOf(':');
    return at > 0 ? { name: x.slice(0, at), key: x.slice(at + 1) } : { name: i ? `app${i + 1}` : 'app', key: x };
  }).filter(k => k.key.length >= 8);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    port: num(env, 'PORT', 8080, 0, 65535),
    host: env.HOST || '0.0.0.0',
    dataDir: env.DATA_DIR || './data',
    retentionH: num(env, 'RETENTION_HOURS', 72, 1, 24 * 30),
    maxDbMb: num(env, 'MAX_DB_MB', 2048, 16),
    minFreeMb: num(env, 'MIN_FREE_DISK_MB', 500, 0),
    liveWindowMin: num(env, 'LIVE_WINDOW_MIN', 60, 5, 24 * 60),
    minEvery: num(env, 'MIN_PUSH_EVERY', 1, 0.5, 60),
    defaultEvery: num(env, 'PUSH_EVERY', 3, 0.5, 300),
    defaultTrailS: num(env, 'DEFAULT_TRAIL_S', 600, 0, 24 * 3600),
    appKeys: parseKeys(env.APP_KEYS),
    adminToken: env.ADMIN_TOKEN || '',
    contact: env.CONTACT || '',
    lt24: bool(env, 'LT24', true),
    trustProxy: bool(env, 'TRUST_PROXY', false),
    pilotTtlDays: num(env, 'PILOT_TTL_DAYS', 90, 1),
    rateHttp: num(env, 'RATE_HTTP_PER_MIN', 600, 10),
    maxWsPerIp: num(env, 'MAX_WS_PER_IP', 20, 1),
    maxBatch: num(env, 'MAX_BATCH', 5000, 10, 50000),
    rateNewDevice: num(env, 'RATE_NEW_DEVICE_PER_MIN', 20, 1),
    maxWsPerMin: num(env, 'MAX_WS_PER_MIN', 600, 10),
    vapidPublic: env.VAPID_PUBLIC_KEY || '',
    vapidPrivate: env.VAPID_PRIVATE_KEY || '',
    vapidSubject: env.VAPID_SUBJECT || subjectOf(env.CONTACT),
    privacyUrl: /^https:\/\/\S+$/.test(env.PRIVACY_URL ?? '') ? env.PRIVACY_URL! : '',
    legalUrl: /^https:\/\/\S+$/.test(env.LEGAL_URL ?? '') ? env.LEGAL_URL! : '',
    obstaclesUrl: obstaclesOf(env.OBSTACLES_URL),
    sitesUrl: obstaclesOf(env.SITES_URL, SITES_URL),
    stationsWindsmobi: bool(env, 'STATIONS_WINDSMOBI', false) ? WINDSMOBI_URL : '',
    stationsUrl: /^https:\/\/[^\s/]+\/\S*$/.test(env.STATIONS_URL?.trim() ?? '') ? env.STATIONS_URL!.trim() : '',
    windUrl: /^https:\/\/[^\s/]+\/\S*$/.test(env.WIND_URL?.trim() ?? '') ? env.WIND_URL!.trim() : '',
    airspacesUrl: obstaclesOf(env.AIRSPACES_URL, AIRSPACES_URL),
    appData: appDataOf(env),
  };
}

const list = (v: string | undefined) => (v ?? '').split(/[\s,]+/).filter(k => k.length >= 8);

/** PACKS_DIR, OBSTACLES_BUILD, AIRSPACE_MIRROR=1, NOTAM_KEYS, ZSM_KEYS + ZSM_SOURCE : chacun ouvre sa partie de /data/ ; aucun = pas de /data/ */
function appDataOf(env: NodeJS.ProcessEnv): AppDataConfig | null {
  const c: AppDataConfig = {
    dir: join(env.DATA_DIR || './data', 'appdata'),
    packsDir: env.PACKS_DIR?.trim() ?? '',
    buildScript: env.OBSTACLES_BUILD?.trim() ?? '',
    notamKeys: list(env.NOTAM_KEYS),
    zsmKeys: list(env.ZSM_KEYS),
    zsmSource: /^https:\/\/\S+$/.test(env.ZSM_SOURCE ?? '') ? env.ZSM_SOURCE! : '',
    contact: env.CONTACT || '',
    airspace: bool(env, 'AIRSPACE_MIRROR', false),
  };
  return c.packsDir || c.airspace || c.notamKeys.length || (c.zsmSource && c.zsmKeys.length) ? c : null;
}

/** OBSTACLES_URL, SITES_URL, AIRSPACES_URL : absent = l'adresse par défaut ; « off » (ou toute valeur qui n'est pas une adresse https) = aucun */
function obstaclesOf(v: string | undefined, def = OBSTACLES_URL): string {
  if (v === undefined || v.trim() === '') return def;
  const u = v.trim();
  return /^https:\/\/[^\s/]+\/\S*$/.test(u) ? (u.endsWith('/') ? u : u + '/') : '';
}

/** CONTACT comme « sub » VAPID : une adresse mail ou un site ; sinon vide */
function subjectOf(c: string | undefined): string {
  const v = (c ?? '').trim();
  if (/^(mailto:|https:\/\/)\S+$/i.test(v)) return v;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? 'mailto:' + v : '';
}
