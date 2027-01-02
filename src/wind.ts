// Le vent prévu de la carte publique (WeSoar, 02/01/2027 : « Affiche sur live.wesoar.fr un bouton pour montrer les
// particules de vent ») : celui de l'appli, AROME de Météo-France découpé en cases de 0,5° par le serveur de vent
// (WS Nav tools/wind-forecast). Lu par ce serveur et jamais par les pages : la clé ne quitte pas le serveur.
//   GET /api/v1/wind                        l'index : calcul, zone, hauteurs, heures de chaque jour
//   GET /api/v1/wind/<calcul>/<j>/<h>/<l>/<c>  une case : jour, hauteur, ligne, colonne ; 204 : aucune valeur ; 404 : calcul remplacé

import { gzipSync } from 'node:zlib';

/** l'index est relu après ; une vieille copie sert encore ce temps quand le serveur de vent ne répond pas */
const INDEX_MS = 10 * 60e3, STALE_MS = 3 * 3600e3;
/** cases gardées, compressées (octets) : la machine n'a que 1 Go */
const KEEP_BYTES = 24 * 1048576;
/** demandes au serveur de vent en même temps, et en attente, au plus */
const PARALLEL = 6, WAITING = 400, TIMEOUT_MS = 15000;

interface Index { id: string; rows: number; cols: number; levels: unknown[]; alts?: unknown[]; days: unknown[] }
const indexOf = (u: unknown): Index | null => {
  const o = u as Index;
  return o && typeof o.id === 'string' && /^[\w-]{1,40}$/.test(o.id) && o.rows > 0 && o.cols > 0 && Array.isArray(o.levels) && Array.isArray(o.days) ? o : null;
};

export class Wind {
  private url = '';
  private key = '';
  private ix: { at: number; json: string; v: Index } | null = null;
  private asking: Promise<void> | null = null;
  /** la case compressée, null : aucune valeur ; les plus anciennement servies d'abord */
  private cells = new Map<string, Buffer | null>();
  private bytes = 0;
  private pending = new Map<string, Promise<Buffer | null>>();
  private running = 0;
  private queue: (() => void)[] = [];
  private readonly ua: string;
  private readonly now: () => number;

  constructor(server: string, ua: string, now = () => Date.now()) {
    this.ua = ua; this.now = now;
    // la clé part dans l'en-tête X-WSNav-Key, pas dans l'adresse
    const u = new URL(server);
    this.key = u.searchParams.get('key') ?? '';
    u.searchParams.delete('key');
    this.url = u.toString();
  }

  /** l'index en JSON ; rejeté quand rien d'assez récent n'est là */
  async index(): Promise<string> {
    if (!this.ix || this.now() - this.ix.at >= INDEX_MS) await (this.asking ??= this.readIndex().finally(() => { this.asking = null; }));
    if (!this.ix || this.now() - this.ix.at >= STALE_MS) throw new Error('vent prévu : pas de réponse');
    return this.ix.json;
  }

  private async readIndex() {
    try {
      const r = await this.ask(''), v = r.ok ? indexOf(await r.json()) : null;
      if (!v) return;
      if (v.id !== this.ix?.v.id) { this.cells.clear(); this.bytes = 0; }
      this.ix = { at: this.now(), json: JSON.stringify(v), v };
    } catch { /* la copie d'avant sert encore */ }
  }

  /** une case du calcul en cours ; undefined : pas une case de ce calcul */
  async cell(id: string, d: number, l: number, r: number, c: number): Promise<Buffer | null | undefined> {
    await this.index();
    const ix = this.ix!.v;
    if (id !== ix.id || d >= ix.days.length || l >= ix.levels.length + (ix.alts?.length ?? 0) || r >= ix.rows || c >= ix.cols) return undefined;
    const k = `${id}/${d}/${l}/${r}/${c}`, hit = this.cells.get(k);
    if (hit !== undefined) { this.cells.delete(k); this.cells.set(k, hit); return hit; }
    let p = this.pending.get(k);
    if (!p) this.pending.set(k, p = this.readCell(k, `id=${id}&d=${d}&l=${l}&r=${r}&c=${c}`).finally(() => this.pending.delete(k)));
    return p;
  }

  private async readCell(k: string, query: string): Promise<Buffer | null> {
    const a = await this.ask(query);
    // le calcul vient d'être remplacé : l'index redemandé à la prochaine demande
    if (a.status === 404 && this.ix) this.ix.at = Math.min(this.ix.at, this.now() - INDEX_MS);
    if (!a.ok) throw new Error('vent prévu ' + a.status);
    const raw = a.status === 204 ? null : Buffer.from(await a.arrayBuffer()), gz = raw?.length ? gzipSync(raw) : null;
    if (k.startsWith(this.ix?.v.id + '/')) {
      this.cells.set(k, gz);
      this.bytes += gz?.length ?? 0;
      for (const [old, b] of this.cells) { if (this.bytes <= KEEP_BYTES) break; this.cells.delete(old); this.bytes -= b?.length ?? 0; }
    }
    return gz;
  }

  private async ask(query: string): Promise<Response> {
    if (this.running >= PARALLEL) {
      if (this.queue.length >= WAITING) throw new Error('vent prévu : trop de demandes');
      await new Promise<void>(ok => this.queue.push(ok));
    }
    this.running++;
    try {
      const r = await fetch(this.url + (query ? (this.url.includes('?') ? '&' : '?') + query : ''), { headers: { 'User-Agent': this.ua, 'X-WSNav-Key': this.key }, signal: AbortSignal.timeout(TIMEOUT_MS) });
      // lu en entier avant de laisser la place
      return new Response(r.status === 204 ? null : await r.arrayBuffer(), { status: r.status });
    } finally { this.running--; this.queue.shift()?.(); }
  }
}
