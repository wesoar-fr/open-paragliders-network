// Les espaces aériens au format OpenAIR (v2 de Naviter, celui des fichiers par pays d'openAIP) : chaque zone, son
// contour en points [lon, lat], sa classe, son type et ses limites. Ne garde que ce que les cartes dessinent : nom,
// classe (AC), type (AY), plancher (AL), plafond (AH), fenêtres d'activation (AA), et le contour : points (DP), arcs
// (DA, DB) et cercles (DC) autour du centre donné par V X=, dans le sens donné par V D=.

const FT = 0.3048, NM = 1852, R = 6371008.8, RAD = Math.PI / 180;

/** référence d'une limite : le sol (GND), le niveau de la mer (MSL), au-dessus du sol (AGL), un niveau de vol (STD) */
export type AltRef = 'GND' | 'MSL' | 'AGL' | 'STD' | 'UNL';
/** une limite : son texte (« 3000 ft AMSL », « FL65 », « GND », « UNL »), en mètres et sa référence ; `m` est null
 *  quand le texte n'a pas pu être lu (montré tel quel) */
export interface Limit { text: string; m: number | null; ref: AltRef | null }

export interface Zone {
  name: string;
  /** classe OACI (A à G, UNC quand elle n'est pas donnée) */
  cls: string;
  /** type d'openAIP (CTR, TMA, CTA, R, P, Q, GSEC, RMZ, TMZ, OFR…) ; vide en OpenAIR classique sans AY */
  type: string;
  lower: Limit;
  upper: Limit;
  /** fenêtres d'activation (s, UTC) ; vide : toujours active ; `notam` : activée par NOTAM, heures inconnues */
  act: [number, number][];
  notam: boolean;
  /** contour fermé, [lon, lat] */
  ring: [number, number][];
  /** [ouest, sud, est, nord] */
  bbox: [number, number, number, number];
}

/** « 1 500 », « 1,500 » : séparateurs de milliers ; « 2,5 » : virgule décimale */
const plain = (s: string) => s.replace(/(\d)[ ,](?=\d{3}(?!\d))/g, '$1').replace(/(\d),(\d)/g, '$1.$2');

/** une limite telle qu'écrite : GND, UNL, FL65, 3000ft AMSL, 1000 ft AGL, 300 m SOL ; illisible : le texte seul */
export function parseLimit(s: string): Limit {
  const raw = s.trim().replace(/\s+/g, ' ');
  const t = plain(raw.toUpperCase()).replace(/\s*[.;,]$/, '');
  if (/^(GND|SFC|SOL|SURFACE|0)$/.test(t)) return { text: 'GND', m: 0, ref: 'GND' };
  if (/^(UNL|UNLIM|UNLTD|UNLIMITED)$/.test(t)) return { text: 'UNL', m: null, ref: 'UNL' };
  let m = /^FL\s*(\d+)$/.exec(t);
  if (m) return { text: `FL${+m[1]}`, m: Math.round(+m[1] * 100 * FT), ref: 'STD' };
  // le M de « 1500 MSL » n'est pas le mètre ; AAL, QFE, SOL, ASOL : au-dessus du sol
  m = /^(-?\d+(?:\.\d+)?)\s*(FT|F|M(?!SL))?\s*(AMSL|MSL|ASL|QNH|AGL|AGND|ASFC|SFC|GND|AAL|QFE|A?SOL|STD)?$/.exec(t);
  if (m) {
    const metres = m[2] === 'M', v = +m[1] * (metres ? 1 : FT);
    if (m[3] === 'STD') return { text: `FL${Math.round(v / FT / 100)}`, m: Math.round(v), ref: 'STD' };
    const agl = !!m[3] && /AGL|AGND|ASFC|SFC|GND|AAL|QFE|SOL/.test(m[3]);
    return { text: `${+m[1]} ${metres ? 'm' : 'ft'} ${agl ? 'AGL' : 'AMSL'}`, m: Math.round(v), ref: agl ? 'AGL' : 'MSL' };
  }
  return { text: raw, m: null, ref: null };
}

/** « 46:02:56 N 006:09:33 E », « 46:02.93N 006:09.55E », « 46.0489N 6.1592E » → [lon, lat] */
export function parseCoord(s: string): [number, number] | null {
  let lat: number, lon: number;
  const m = /(\d+):(\d+)(?::(\d+(?:\.\d+)?)|(\.\d+))?\s*([NS])\s*,?\s*(\d+):(\d+)(?::(\d+(?:\.\d+)?)|(\.\d+))?\s*([EW])/i.exec(s);
  if (m) {
    lat = +m[1] + (+m[2] + (m[4] ? +m[4] : 0)) / 60 + (m[3] ? +m[3] / 3600 : 0);
    lon = +m[6] + (+m[7] + (m[9] ? +m[9] : 0)) / 60 + (m[8] ? +m[8] / 3600 : 0);
    if (/S/i.test(m[5])) lat = -lat;
    if (/W/i.test(m[10])) lon = -lon;
  } else {
    const d = /(\d+(?:\.\d+)?)\s*([NS])\s*,?\s*(\d+(?:\.\d+)?)\s*([EW])/i.exec(s);
    if (!d) return null;
    lat = /S/i.test(d[2]) ? -d[1] : +d[1];
    lon = /W/i.test(d[4]) ? -d[3] : +d[3];
  }
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? [lon, lat] : null;
}

/** le point à `d` m de `c` ([lon, lat]) au cap `brg` (degrés, depuis le nord, sens des aiguilles) */
export function destination(c: [number, number], brg: number, d: number): [number, number] {
  const la1 = c[1] * RAD, lo1 = c[0] * RAD, b = brg * RAD, a = d / R;
  const la2 = Math.asin(Math.sin(la1) * Math.cos(a) + Math.cos(la1) * Math.sin(a) * Math.cos(b));
  const lo2 = lo1 + Math.atan2(Math.sin(b) * Math.sin(a) * Math.cos(la1), Math.cos(a) - Math.sin(la1) * Math.sin(la2));
  return [((lo2 / RAD + 540) % 360) - 180, la2 / RAD];
}
export function distance(a: [number, number], b: [number, number]): number {
  const dla = (b[1] - a[1]) * RAD, dlo = (b[0] - a[0]) * RAD;
  const h = Math.sin(dla / 2) ** 2 + Math.cos(a[1] * RAD) * Math.cos(b[1] * RAD) * Math.sin(dlo / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}
export function bearing(a: [number, number], b: [number, number]): number {
  const la1 = a[1] * RAD, la2 = b[1] * RAD, dlo = (b[0] - a[0]) * RAD;
  return (Math.atan2(Math.sin(dlo) * Math.cos(la2), Math.cos(la1) * Math.sin(la2) - Math.sin(la1) * Math.cos(la2) * Math.cos(dlo)) / RAD + 360) % 360;
}

/** un arc de `a1` à `a2` (caps en degrés), un point tous les 5° au plus ; même cap aux deux bouts : le cercle entier */
export function arc(center: [number, number], r: number, a1: number, a2: number, cw: boolean): [number, number][] {
  let span = cw ? (a2 - a1 + 360) % 360 : -((a1 - a2 + 360) % 360);
  if (Math.abs(span) < 1e-6) span = cw ? 360 : -360;
  const n = Math.max(4, Math.ceil(Math.abs(span) / 5)), out: [number, number][] = [];
  for (let i = 0; i <= n; i++) out.push(destination(center, a1 + (span * i) / n, r));
  return out;
}

/** « AA 2026-12-02T08:00:00Z/2026-12-10T13:00:00Z » : une fenêtre (s) ; « AA NONE » : par NOTAM */
const aaWindow = (s: string): [number, number] | null => {
  const [a, b] = s.split('/').map(x => Date.parse(x.trim()) / 1000);
  return Number.isFinite(a) && Number.isFinite(b) && b > a ? [a, b] : null;
};

/** les zones d'un fichier OpenAIR ; une zone de moins de 3 points est laissée */
export function parseOpenAir(text: string): Zone[] {
  const out: Zone[] = [];
  type Cur = { name: string; cls: string; type: string; lower?: Limit; upper?: Limit; act: [number, number][]; notam: boolean; pts: [number, number][] };
  let cur: Cur | null = null, center: [number, number] | null = null, cw = true;
  const flush = () => {
    if (cur && cur.pts.length >= 3) {
      const ring = cur.pts;
      const a = ring[0], z = ring[ring.length - 1];
      if (a[0] !== z[0] || a[1] !== z[1]) ring.push([a[0], a[1]]);
      let w = 180, s = 90, e = -180, n = -90;
      for (const [lo, la] of ring) { if (lo < w) w = lo; if (lo > e) e = lo; if (la < s) s = la; if (la > n) n = la; }
      out.push({
        name: cur.name || '?', cls: cur.cls, type: cur.type,
        lower: cur.lower ?? { text: 'GND', m: 0, ref: 'GND' }, upper: cur.upper ?? { text: '?', m: null, ref: null },
        act: cur.act, notam: cur.notam, ring, bbox: [w, s, e, n],
      });
    }
    cur = null; center = null; cw = true;
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\*.*$/, '').trim();
    if (!line) continue;
    const key = line.slice(0, 2).toUpperCase(), rest = line.slice(2).trim();
    if (key === 'AC') { flush(); cur = { name: '', cls: rest.toUpperCase(), type: '', act: [], notam: false, pts: [] }; continue; }
    if (!cur) continue;
    const c: Cur = cur;
    switch (key) {
      case 'AY': c.type = rest.toUpperCase(); break;
      case 'AN': c.name = rest; break;
      case 'AL': c.lower = parseLimit(rest); break;
      case 'AH': c.upper = parseLimit(rest); break;
      case 'AA': { const w = aaWindow(rest); if (w) c.act.push(w); else if (/^NONE\b/i.test(rest)) c.notam = true; break; }
      case 'DP': { const p = parseCoord(rest); if (p) c.pts.push(p); break; }
      case 'V ': case 'V\t': {
        const m = /([XD])\s*=\s*(.*)/i.exec(rest);
        if (!m) break;
        if (m[1].toUpperCase() === 'X') center = parseCoord(m[2]); else cw = m[2].trim() !== '-';
        break;
      }
      case 'DC': {
        const r = parseFloat(rest.replace(',', '.'));
        if (center && r > 0) c.pts.push(...arc(center, r * NM, 0, 360, true));
        break;
      }
      case 'DA': {
        const [r, a1, a2] = rest.split(',').map(x => parseFloat(x));
        if (center && [r, a1, a2].every(Number.isFinite)) c.pts.push(...arc(center, r * NM, a1, a2, cw));
        break;
      }
      case 'DB': {
        // « 46:02:56 N, 006:09:33 E, 46:03:00 N, 006:10:00 E » : la virgule entre les deux points suit E ou W
        const two = rest.split(/(?<=[EW])\s*,/i);
        if (two.length !== 2 || !center) break;
        const [a, b] = two.map(parseCoord);
        if (a && b) c.pts.push(...arc(center, distance(center, a), bearing(center, a), bearing(center, b), cw));
        break;
      }
    }
  }
  flush();
  return out;
}
