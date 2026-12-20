// L'état du téléphone du pilote : sa batterie et, sur le réseau mobile, la force du signal. Donné par son logiciel avec
// ses points ou son état (posé OK / pas OK), montré à ceux qui le suivent : carte publique, lien de suivi, alertes,
// back-office. Jamais aux autres logiciels : ils n'en font rien et cela grossirait chaque envoi.

/** ce que le serveur garde : la dernière valeur dite, à l'heure où il l'a reçue */
export interface DeviceState {
  /** heure de réception (s) */
  t: number;
  /** batterie, % */
  bat?: number;
  /** branché sur un chargeur */
  chg?: true;
  /** le réseau qui porte les données : `cell` (mobile), `wifi` (un partage de connexion en vol, le plus souvent) */
  net?: 'cell' | 'wifi';
  /** sur le réseau mobile : barres de 0 à 4, comme sur le téléphone */
  sig?: number;
  /** sur le réseau mobile : 2G, 3G, 4G, 5G */
  gen?: string;
}

const GENS = new Set(['2G', '3G', '4G', '5G']);

/** `dev` d'un envoi ; null s'il n'y a rien d'utilisable. Le signal n'a de sens que sur le réseau mobile */
export function parseDevice(raw: unknown, nowS: number): DeviceState | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const out: DeviceState = { t: Math.floor(nowS) };
  if (typeof r.bat === 'number' && Number.isFinite(r.bat) && r.bat >= 0 && r.bat <= 100) out.bat = Math.round(r.bat);
  if (r.chg === true || r.chg === 1) out.chg = true;
  if (r.net === 'cell' || r.net === 'wifi') out.net = r.net;
  if (out.net === 'cell') {
    if (typeof r.sig === 'number' && Number.isInteger(r.sig) && r.sig >= 0 && r.sig <= 4) out.sig = r.sig;
    if (typeof r.gen === 'string' && GENS.has(r.gen.toUpperCase())) out.gen = r.gen.toUpperCase();
  }
  return out.bat === undefined && out.net === undefined ? null : out;
}

/** même contenu, l'heure à part */
export const sameDevice = (a: DeviceState | undefined, b: DeviceState) =>
  !!a && a.bat === b.bat && a.chg === b.chg && a.net === b.net && a.sig === b.sig && a.gen === b.gen;
