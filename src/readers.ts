// Les accès en lecture au back-office : un code par organisme (une fédération…), créé, renouvelé ou retiré au
// back-office (⚙). Avec ce code, la carte du back-office montre les vols de tout l'historique, pilotes cachés de la carte
// publique compris, mais ni les points au sol (privés), ni les identifiants d'appareil, ni les pilotes bloqués, et
// aucune action (bannir, effacer, clés, journal). Seule l'empreinte du code est gardée : il n'est montré qu'à sa création.

import { createHash, randomBytes } from 'node:crypto';
import { AppError } from './apps.ts';
import type { ReaderRow, Store } from './store.ts';

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const newKey = () => 'opr_' + randomBytes(24).toString('base64url');
const clean = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

export class Readers {
  /** empreinte → nom : les codes acceptés en ce moment */
  private keys = new Map<string, string>();
  /** requêtes depuis le dernier enregistrement (entretien chaque minute) */
  private hits = new Map<string, { requests: number; seen: number }>();
  private readonly store: Store;

  constructor(store: Store) {
    this.store = store;
    this.reload();
  }

  private reload() {
    this.keys.clear();
    for (const r of this.store.allReaders()) if (!r.revoked) this.keys.set(r.hash, r.name);
  }

  /** nom de l'organisme si le code est bon */
  check(key: unknown): string | null {
    return typeof key === 'string' && key ? this.keys.get(sha256(key)) ?? null : null;
  }

  count(name: string, nowS: number) {
    const h = this.hits.get(name) ?? { requests: 0, seen: 0 };
    h.requests++; h.seen = nowS;
    this.hits.set(name, h);
  }
  flush() {
    for (const [name, h] of this.hits) this.store.readerCount(name, h.requests, h.seen);
    this.hits.clear();
  }

  list() {
    this.flush();
    return { readers: this.store.allReaders().map(({ hash: _h, ...r }) => r) };
  }

  add(raw: Record<string, unknown>, nowS: number) {
    const name = clean(raw.name, 40);
    if (!/^[\p{L}\p{N} ._-]{2,40}$/u.test(name)) throw new AppError('bad-name', 'nom : 2 à 40 lettres, chiffres, espaces, . _ -');
    if (this.store.allReaders().some(r => r.name === name)) throw new AppError('name-taken', 'ce nom existe déjà');
    const key = newKey(), id = this.store.addReader(name, clean(raw.contact, 120), sha256(key), nowS);
    this.reload();
    return { id, name, key };
  }

  private row(id: number): ReaderRow {
    const r = this.store.allReaders().find(x => x.id === id);
    if (!r) throw new AppError('unknown-reader', 'accès inconnu');
    return r;
  }
  /** un nouveau code : l'ancien cesse de marcher tout de suite */
  rotate(id: number, nowS: number) {
    const r = this.row(id), key = newKey();
    this.store.setReaderKey(id, sha256(key), nowS);
    this.reload();
    return { id, name: r.name, key };
  }
  setRevoked(id: number, revoked: boolean) {
    const r = this.row(id);
    this.store.setReaderRevoked(id, revoked);
    this.reload();
    return r.name;
  }
  remove(id: number) {
    const r = this.row(id);
    this.store.deleteReader(id);
    this.reload();
    return r.name;
  }
}
