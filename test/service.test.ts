import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { loadConfig } from '../src/config.ts';
import { parseFix, inBox, boxAround, parseArea } from '../src/fix.ts';
import { mergeProfile, EMPTY_PROFILE } from '../src/profile.ts';
import { Service, HttpError } from '../src/service.ts';
import { Store } from '../src/store.ts';
import { newSub } from '../src/http.ts';

const T0 = 1_790_000_000;
const SECRET = 'secret-de-test-0123456789';

function make(env: Record<string, string> = {}) {
  const cfg = loadConfig({ DATA_DIR: '/tmp', ...env });
  const svc = new Service(cfg, new Store(':memory:'));
  let now = T0;
  svc.clock = () => now;
  return { svc, cfg, tick: (s: number) => { now += s; }, at: () => now };
}
/** un vol en ligne droite vers l'est depuis Annecy, un point toutes les 3 s */
const flight = (t0: number, n: number, lat = 45.9, lon = 6.1, every = 3) =>
  Array.from({ length: n }, (_, i) => [t0 + i * every, lat, lon + i * 0.0005, 1500 + i, 10, 90, 0.5]);

test('parseFix : formats, bornes, valeurs fausses', () => {
  assert.deepEqual(parseFix([T0, 45.123456789, 6.5, 1234.56, 11.234, 365, -2.5], T0, T0 - 3600), { ts: T0, lat: 45.123457, lon: 6.5, alt: 1234.6, spd: 11.23, crs: 5, vz: -2.5 });
  assert.equal(parseFix({ ts: T0 * 1000, lat: 45, lng: 6 }, T0, T0 - 3600)?.ts, T0, 'millisecondes');
  assert.equal(parseFix([T0 + 3600, 45, 6], T0, T0 - 3600), null, 'futur');
  assert.equal(parseFix([T0 - 7200, 45, 6], T0, T0 - 3600), null, 'trop vieux');
  assert.equal(parseFix([T0, 0, 0], T0, T0 - 3600), null, 'GPS sans fix');
  assert.equal(parseFix([T0, 95, 6], T0, T0 - 3600), null);
  assert.equal(parseFix([T0, 45, 6, 99999, 900, null, 300], T0, T0 - 3600)?.alt, null);
  assert.equal(parseFix('x', T0, 0), null);
});

test('zones : boîte, antiméridien, rayon', () => {
  assert.ok(inBox([170, -10, -170, 10], 0, 179));
  assert.ok(inBox([170, -10, -170, 10], 0, -175));
  assert.ok(!inBox([170, -10, -170, 10], 0, 0));
  const b = boxAround(45.9, 6.1, 50);
  assert.ok(inBox(b, 46.2, 6.5) && !inBox(b, 46.5, 6.1));
  assert.equal(parseArea('1,2,3'), 'invalid');
  assert.deepEqual(parseArea('5,45,7,46'), [5, 45, 7, 46]);
  assert.equal(parseArea(undefined), null);
});

test('profil : prénom, nom, voile, nom complet', () => {
  const p = mergeProfile(EMPTY_PROFILE, { firstName: ' Alex ', lastName: 'Pereira', wing: 'Ozone\u0000 Zeno 2', type: 'hangglider' }, 'WS Nav 1.4');
  assert.deepEqual(p, { first: 'Alex', last: 'Pereira', brand: '', wing: 'Ozone Zeno 2', type: 'hangglider', app: 'WS Nav 1.4' });
  assert.equal(mergeProfile(p, { brand: ' Ozone ', wing: 'Zeno 2' }).brand, 'Ozone');
  assert.equal(mergeProfile({ ...p, brand: 'Ozone' }, { wing: 'Zeno 2' }).brand, 'Ozone', 'marque absente : gardée');
  assert.equal(mergeProfile({ ...p, brand: 'Ozone' }, { brand: '' }).brand, '', 'chaîne vide : effacée');
  assert.deepEqual(mergeProfile(p, { wing: 'Advance Omega' }).first, 'Alex', 'champ absent : gardé');
  assert.equal(mergeProfile(p, { name: 'Jean Dupont Durand' }).last, 'Dupont Durand');
  assert.equal(mergeProfile(p, { type: 'avion' }).type, 'hangglider');
});

test('appareil : réservé par son secret, refus d’un autre secret', () => {
  const { svc } = make();
  const r = svc.ingest({ device: 'wsnav-abc123', secret: SECRET, pilot: { first: 'Alex', last: 'P', wing: 'Zeno 2' }, app: 'WS Nav', points: flight(T0 - 30, 5) });
  assert.equal(r.stored, 5);
  assert.throws(() => svc.ingest({ device: 'wsnav-abc123', secret: 'un-autre-secret-123456', points: [] }), (e: HttpError) => e.status === 403);
  assert.throws(() => svc.ingest({ device: 'x', secret: SECRET }), (e: HttpError) => e.code === 'bad-device');
  assert.throws(() => svc.ingest({ device: 'wsnav-zzz999', secret: 'court' }), (e: HttpError) => e.code === 'bad-secret');
  assert.equal(svc.live.pilots.get(Number(r.pilot))?.profile.wing, 'Zeno 2');
});

test('renvoi après une réponse perdue : rien en double', () => {
  const { svc } = make();
  const pts = flight(T0 - 60, 10);
  const a = svc.ingest({ device: 'wsnav-dup001', secret: SECRET, points: pts });
  const b = svc.ingest({ device: 'wsnav-dup001', secret: SECRET, points: [...pts, ...flight(T0 - 30, 5).slice(0, 0), [T0, 45.9, 6.2]] });
  assert.equal(a.stored, 10);
  assert.equal(b.stored, 1);
  assert.equal(b.dup, 10);
  assert.equal(b.last, T0);
  assert.equal(svc.store.count().n, 11);
});

test('direct : image, suite, trace d’un pilote nouveau, reprise après coupure', () => {
  const { svc, tick, at } = make();
  const A = svc.ingest({ device: 'pilote-aaaa', secret: SECRET, pilot: { first: 'A' }, points: flight(T0 - 900, 300) });
  // le monde entier : tous les points de tous (THIN ne joue pas, voir « loin du centre »)
  const sub = newSub(svc, null, 600, null, false);
  const snap = svc.live.collect(sub, at(), { snapshot: true });
  assert.equal(snap.pilots.length, 1);
  assert.equal(snap.pilots[0].trail, true);
  assert.equal(snap.pilots[0].p?.first, 'A');
  // trace des 10 dernières minutes : 200 points (de T0-600 à T0-3)
  assert.equal(snap.pilots[0].pts?.length, 200);

  tick(3);
  svc.ingest({ device: 'pilote-aaaa', secret: SECRET, points: [[at(), 45.9, 6.3, 1600, 10, 90, 1]] });
  const B = svc.ingest({ device: 'pilote-bbbb', secret: SECRET, pilot: { first: 'B' }, points: flight(at() - 120, 41, 46, 6.5) });
  const d = svc.live.collect(sub, at());
  const a = d.pilots.find(x => x.id === A.pilot)!, b = d.pilots.find(x => x.id === B.pilot)!;
  assert.equal(a.pts?.length, 1, 'seulement le point nouveau');
  assert.equal(a.p, undefined, 'profil déjà envoyé');
  assert.equal(b.trail, true, 'pilote nouveau : sa trace');
  assert.equal(b.pts?.length, 41);

  // coupure : l'abonné garde son curseur ; pendant ce temps A envoie 10 points et C arrive
  const cursor = d.seq;
  for (let i = 0; i < 10; i++) { tick(3); svc.ingest({ device: 'pilote-aaaa', secret: SECRET, points: [[at(), 45.9, 6.31 + i * 0.001, 1600]] }); }
  const C = svc.ingest({ device: 'pilote-cccc', secret: SECRET, points: flight(at() - 30, 11, 45.5, 6) });
  const r = newSub(svc, null, 600, null, false);
  r.cursor = cursor;
  const back = svc.live.collect(r, at(), { snapshot: true, infer: true });
  assert.equal(back.reset, undefined);
  assert.equal(back.pilots.find(x => x.id === A.pilot)?.pts?.length, 10, 'A : les 10 points manqués, pas sa trace');
  assert.equal(back.pilots.find(x => x.id === A.pilot)?.trail, undefined);
  assert.equal(back.pilots.find(x => x.id === C.pilot)?.trail, true, 'C : sa trace');
  assert.equal(back.pilots.find(x => x.id === B.pilot), undefined, 'B : rien de neuf');
});

test('point en retard (pilote revenu dans le réseau) : envoyé aux abonnés, trace triée par heure', () => {
  const { svc, at } = make();
  svc.ingest({ device: 'pilote-late', secret: SECRET, points: [[at() - 300, 45.9, 6.1], [at(), 45.9, 6.2]] });
  const sub = newSub(svc, null, 600, null, false);
  svc.live.collect(sub, at(), { snapshot: true });
  const r = svc.ingest({ device: 'pilote-late', secret: SECRET, points: flight(at() - 297, 98) });
  assert.equal(r.stored, 98);
  const u = svc.live.collect(sub, at());
  assert.equal(u.pilots[0].pts?.length, 98);
  const tr = svc.live.pilots.get(Number(r.pilot))!.track;
  assert.ok(tr.every((f, i) => !i || f.ts > tr[i - 1].ts));
  assert.equal(tr.length, 100);
});

test('zone : un pilote qui en sort n’est plus suivi, il revient avec sa trace', () => {
  const { svc, tick, at } = make();
  svc.ingest({ device: 'pilote-zone', secret: SECRET, points: [[at(), 45.9, 6.1]] });
  // une zone de 16 km de côté autour de lui : tous ses points tant qu'il est près du centre (THIN)
  const sub = newSub(svc, [6, 45.85, 6.2, 45.95], 600, null, false);
  assert.equal(svc.live.collect(sub, at(), { snapshot: true }).pilots.length, 1);
  tick(3); svc.ingest({ device: 'pilote-zone', secret: SECRET, points: [[at(), 45.9, 5.9]] });
  assert.equal(svc.live.collect(sub, at()).pilots[0].pts?.length, 1, 'le point de sortie est envoyé');
  tick(3); svc.ingest({ device: 'pilote-zone', secret: SECRET, points: [[at(), 45.9, 5.8]] });
  assert.equal(svc.live.collect(sub, at()).pilots.length, 0);
  tick(3); svc.ingest({ device: 'pilote-zone', secret: SECRET, points: [[at(), 45.9, 6.05]] });
  const back = svc.live.collect(sub, at()).pilots[0];
  assert.equal(back.trail, true);
  assert.equal(back.pts?.length, 4);
});

test('loin du centre de la zone : un point toutes les 5 s au-delà de 10 km, 15 s au-delà de 25 km, les proches tous', () => {
  const { svc, tick, at } = make();
  // un abonné à Annecy (45.9, 6.13), 40 km autour : un pilote à côté, un à 15 km, un à 35 km
  const near = svc.ingest({ device: 'pilote-near', secret: SECRET, points: flight(at() - 60, 21, 45.9, 6.13) });
  const mid = svc.ingest({ device: 'pilote-midd', secret: SECRET, points: flight(at() - 60, 21, 46.03, 6.2) });
  const far = svc.ingest({ device: 'pilote-farr', secret: SECRET, points: flight(at() - 60, 21, 45.9, 6.58) });
  const sub = newSub(svc, parseArea(undefined, [45.9, 6.13], 40) as never, 600, null, false);
  const snap = svc.live.collect(sub, at(), { snapshot: true });
  const n = (u: typeof snap, id: string) => u.pilots.find(x => x.id === id)?.pts?.length ?? 0;
  // 60 s de trace, un point toutes les 3 s
  assert.equal(n(snap, near.pilot), 21);
  assert.equal(n(snap, mid.pilot), 11, 'à 15 km : toutes les 6 s (un point sur deux, 5 s au moins)');
  assert.equal(n(snap, far.pilot), 5, 'à 35 km : toutes les 15 s');
  const every = { near: 0, mid: 0, far: 0 };
  for (let i = 0; i < 20; i++) {
    tick(1);
    for (const [k, d, lon] of [['near', 'pilote-near', 6.14], ['mid', 'pilote-midd', 6.21], ['far', 'pilote-farr', 6.59]] as const) svc.ingest({ device: d, secret: SECRET, points: [[at(), k === 'mid' ? 46.03 : 45.9, lon, 1500]] });
    const u = svc.live.collect(sub, at());
    every.near += n(u, near.pilot); every.mid += n(u, mid.pilot); every.far += n(u, far.pilot);
  }
  assert.deepEqual(every, { near: 20, mid: 4, far: 1 }, 'en 20 s : chaque seconde, toutes les 5 s, toutes les 15 s');
  // le back-office voit tout
  const admin = newSub(svc, parseArea(undefined, [45.9, 6.13], 40) as never, 600, null, true);
  assert.equal(n(svc.live.collect(admin, at(), { snapshot: true }), far.pilot), 41);
});

test('50 pilotes au plus pour un abonné : les SOS, ses amis, puis les plus proches ; les autres jamais', () => {
  const { svc, tick, at } = make();
  // 60 pilotes alignés vers l'est, de 0 à 5,9 km du centre
  const dev = (i: number) => `pilote-n${String(i).padStart(3, '0')}`;
  const lon = new Map<number, number>(Array.from({ length: 60 }, (_, i) => [i, 6.13 + i * 0.0013]));
  const ids = Array.from({ length: 60 }, (_, i) => svc.ingest({ device: dev(i), secret: SECRET, points: [[at(), 45.9, lon.get(i)!]] }).pilot);
  // le 59e en SOS, les 57e et 58e ses amis
  svc.setStatus({ device: dev(59), secret: SECRET, state: 'sos', lat: 45.9, lon: lon.get(59)!, alt: 1200 });
  const sub = newSub(svc, parseArea(undefined, [45.9, 6.13], 40) as never, 600, null, false, [ids[57], ids[58]].join(','));
  const snap = new Set(svc.live.collect(sub, at(), { snapshot: true }).pilots.map(u => u.id));
  assert.equal(snap.size, 50);
  assert.ok(snap.has(ids[59]) && snap.has(ids[57]) && snap.has(ids[58]), 'SOS et amis d\'abord');
  assert.ok(snap.has(ids[46]) && !snap.has(ids[47]), 'puis les 47 plus proches');
  const got = new Set<string>();
  const move = () => { tick(1); for (let i = 0; i < 60; i++) svc.ingest({ device: dev(i), secret: SECRET, points: [[at(), 45.9, lon.get(i)!]] }); };
  for (let s = 0; s < 5; s++) { move(); for (const u of svc.live.collect(sub, at()).pilots) got.add(u.id); }
  assert.ok(got.size <= 50 && !got.has(ids[50]), 'les autres : rien, même un point de temps en temps');
  // le 52e vient au centre : il entre (avec sa trace) au plus PICK_EVERY s après, le 47e le plus loin de ceux reçus sort
  lon.set(52, 6.13);
  let entered: { trail?: true } | undefined;
  for (let s = 0; s < 12 && !entered; s++) { move(); entered = svc.live.collect(sub, at()).pilots.find(u => u.id === ids[52]); }
  assert.equal(entered?.trail, true);
  move();
  const after = new Set(svc.live.collect(sub, at()).pilots.map(u => u.id));
  assert.ok(after.has(ids[52]) && !after.has(ids[46]) && after.size <= 50);
  // sans état (HTTP, reprise) : la même règle
  const http = newSub(svc, parseArea(undefined, [45.9, 6.13], 40) as never, 600, null, false);
  assert.equal(svc.live.collect(http, at(), { snapshot: true }).pilots.length, 50);
  // le back-office voit tout
  const admin = newSub(svc, parseArea(undefined, [45.9, 6.13], 40) as never, 600, null, true);
  assert.equal(svc.live.collect(admin, at(), { snapshot: true }).pilots.length, 60);
});

test('SOS : un abonné arrivé longtemps après l’alerte la reçoit quand même, dans sa zone seulement', () => {
  const { svc, tick, at } = make();
  const A = svc.ingest({ device: 'pilote-sos1', secret: SECRET, pilot: { first: 'Paul' }, points: flight(at() - 300, 100) });
  svc.setStatus({ device: 'pilote-sos1', secret: SECRET, state: 'sos', lat: 45.91, lon: 6.15, alt: 1200 });
  const late = (area: string, mins: number) => {
    const sub = newSub(svc, parseArea(area) as never, 600, null, false);
    return svc.live.collect(sub, at(), { snapshot: true }).pilots.find(x => x.id === A.pilot);
  };
  // 2 h plus tard : son dernier point est sorti de la fenêtre du direct (1 h), l'alerte reste
  tick(2 * 3600);
  svc.maintain();
  assert.equal(svc.live.last(Number(A.pilot)), undefined);
  const got = late('5,45,7,47', 120);
  assert.equal(got?.p?.status?.state, 'sos');
  assert.equal(got?.p?.first, 'Paul');
  assert.equal(got?.pts, undefined, 'pas de point du direct, seulement son état');
  assert.equal(late('10,45,11,47', 120), undefined, 'hors de la zone : rien');

  // 50 min après l'alerte, son dernier point est encore là mais trop vieux pour un abonné qui veut 10 min
  const { svc: s2, tick: t2, at: at2 } = make();
  const B = s2.ingest({ device: 'pilote-sos2', secret: SECRET, points: flight(at2() - 300, 100) });
  s2.setStatus({ device: 'pilote-sos2', secret: SECRET, state: 'sos' });
  t2(50 * 60);
  const sub = newSub(s2, parseArea('5,45,7,47') as never, 600, 600, false);
  const b = s2.live.collect(sub, at2(), { snapshot: true }).pilots.find(x => x.id === B.pilot);
  assert.equal(b?.p?.status?.state, 'sos');
  assert.equal(b?.pts?.length, 1, 'son dernier point, là où il est posé');

  // il annule : plus rien pour un abonné nouveau
  svc.setStatus({ device: 'pilote-sos1', secret: SECRET, state: 'none' });
  assert.equal(late('5,45,7,47', 0), undefined);
});

test('au sol (gnd) : privé, seulement au lien de suivi ; public en SOS', () => {
  const { svc, tick, at } = make();
  const dev = { device: 'pilote-sol1', secret: SECRET };
  const token = 'jeton-de-suivi-0123456789abc';
  svc.share({ ...dev, token });
  // au déco puis en vol puis posé : le logiciel marque les points au sol
  const ground = (t0: number, n: number, lat: number, lon: number) => Array.from({ length: n }, (_, i) => [t0 + i * 3, lat, lon, 500, 0, null, 0, 1]);
  const t0 = at() - 900;
  const A = svc.ingest({ ...dev, points: [...ground(t0, 20, 45.8, 6.0), ...flight(t0 + 60, 200), ...ground(t0 + 660, 30, 45.95, 6.3)] });
  const pid = Number(A.pilot);
  assert.equal(A.stored, 250);
  assert.equal(svc.live.pilots.get(pid)!.track.length, 200, 'le direct n’a que le vol');
  assert.equal(svc.live.last(pid)!.lat, 45.9);
  const sub = newSub(svc, null, 3600, null, false);
  const pts = svc.live.collect(sub, at(), { snapshot: true }).pilots.find(x => x.id === A.pilot)!.pts!;
  assert.ok(pts.every(f => f[2] !== 6.0 && f[2] !== 6.3), 'aucun abonné ne voit le pilote au sol');
  tick(60);
  svc.dayMap.refresh(at());
  assert.ok(svc.mapPilot(pid, null).pts.every(f => f[2] !== 6.0 && f[2] !== 6.3), 'la carte publique non plus');
  assert.equal(svc.mapList().pilots.find(x => x.id === A.pilot)!.last[2], 6.1 + 199 * 0.0005);
  const link = svc.shared(token, null).pts;
  assert.ok(link.some(f => f[2] === 6.0) && link.some(f => f[2] === 6.3), 'le lien de suivi voit tout');
  assert.equal(A.last, t0 + 660 + 29 * 3);
  assert.ok(link.filter(f => f[2] === 6.3).every(f => f[7] === 1) && link.filter(f => f[2] !== 6.0 && f[2] !== 6.3).every(f => f.length === 7), 'le lien de suivi sait quels points sont au sol');
  const onMap = () => svc.mapList().pilots.find(x => x.id === A.pilot)! as { ground?: string; last: number[] };
  assert.equal(onMap().ground, 'foot', 'la carte publique le sait posé, à pied');
  // il roule (au sol pour son logiciel, 15 m/s) : en voiture, toujours sans montrer où
  svc.ingest({ ...dev, points: Array.from({ length: 4 }, (_, i) => [at() - 12 + i * 3, 45.97, 6.32 + i * 0.0005, 480, 15, 90, 0, 1]) });
  assert.equal(onMap().ground, 'car');
  assert.equal(onMap().last[2], 6.1 + 199 * 0.0005);

  // en SOS : son dernier point au sol devient l'endroit de l'alerte, et ses points suivants sont publics
  svc.setStatus({ ...dev, state: 'sos' });
  assert.equal(svc.live.pilots.get(pid)!.profile.status!.lon, 6.3215, 'son dernier point au sol, au bout de la route');
  svc.ingest({ ...dev, points: ground(at(), 2, 45.96, 6.31) });
  assert.equal(svc.live.last(pid)!.lon, 6.31);
  assert.ok(svc.sosList().pilots[0].pts.some(f => f[2] === 6.3), 'la page SOS montre sa trace au sol');
});

test('posé (gnd) : dit aux abonnés tout de suite, sans position, jusqu’au redécollage', () => {
  const { svc, tick, at } = make();
  const dev = { device: 'pilote-sol3', secret: SECRET };
  const ground = (t0: number, n: number) => Array.from({ length: n }, (_, i) => [t0 + i * 3, 45.95, 6.3, 500, 0, null, 0, 1]);
  const A = svc.ingest({ ...dev, pilot: { first: 'Zoé' }, points: flight(at() - 300, 100) });
  const pid = Number(A.pilot);
  const sub = newSub(svc, null, 600, null, false);
  assert.equal(svc.live.collect(sub, at(), { snapshot: true }).pilots[0].gnd, undefined, 'en vol');

  // il pose : ses derniers points de vol et le premier au sol partent ensemble
  tick(6);
  const cursor = sub.cursor;
  svc.ingest({ ...dev, points: [[at() - 3, 45.9, 6.15, 1000, 8, 90, -1], ...ground(at(), 2)] });
  const landed = at();
  const u = svc.live.collect(sub, at()).pilots[0];
  assert.equal(u.gnd, landed, 'l’heure de son premier point au sol');
  assert.equal(u.pts?.length, 1, 'ses points au sol restent privés');
  assert.equal(u.pts?.[0][2], 6.15);
  // au sol, il continue d'envoyer : rien de plus pour les abonnés
  tick(9);
  svc.ingest({ ...dev, points: ground(at(), 3) });
  assert.equal(svc.live.collect(sub, at()).pilots.length, 0);
  assert.equal(svc.live.pilots.get(pid)!.gnd, landed);

  // un abonné arrivé après le posé : sa trace, et il est dit au sol
  const late = svc.live.collect(newSub(svc, null, 600, null, false), at(), { snapshot: true }).pilots[0];
  assert.equal(late.trail, true);
  assert.equal(late.gnd, landed);
  // reprise sans état depuis avant le posé (HTTP) : le point manqué et l'état, pas toute la trace
  const r = newSub(svc, null, 600, null, false);
  r.cursor = cursor;
  const back = svc.live.collect(r, at(), { snapshot: true, infer: true }).pilots[0];
  assert.equal(back.gnd, landed);
  assert.equal(back.trail, undefined);
  assert.equal(back.pts?.length, 1);

  // il redécolle : un point public plus récent, plus d'état au sol
  tick(60);
  svc.ingest({ ...dev, points: [[at(), 45.95, 6.3, 520, 9, 90, 1]] });
  assert.equal(svc.live.collect(sub, at()).pilots[0].gnd, undefined);
  // et repose, cette fois sans point de vol dans le même envoi : l'état part seul
  tick(30);
  svc.ingest({ ...dev, points: ground(at(), 1) });
  const again = svc.live.collect(sub, at()).pilots;
  assert.deepEqual(again, [{ id: A.pilot, gnd: at() }]);
  assert.equal(svc.live.collect(sub, at()).pilots.length, 0, 'dit une fois');
  // lecture sans état (curseur inchangé, rien d'autre n'est arrivé) : l'état seul, pas la trace
  const poll = newSub(svc, null, 600, null, false);
  const [seen] = svc.live.collect(poll, at(), { snapshot: true, infer: true }).pilots;
  assert.deepEqual([seen.id, seen.gnd, seen.pts, seen.trail], [A.pilot, at(), undefined, undefined]);

  // jamais décollé : rien à dire
  const B = svc.ingest({ device: 'pilote-sol4', secret: SECRET, points: ground(at(), 5) });
  assert.equal(svc.live.pilots.get(Number(B.pilot))!.gnd, 0);
  // en SOS, ses points au sol sont publics : c'est sa position qui le dit
  svc.setStatus({ ...dev, state: 'sos' });
  tick(3);
  svc.ingest({ ...dev, points: ground(at(), 1) });
  assert.equal(svc.live.collect(newSub(svc, null, 600, null, false), at(), { snapshot: true }).pilots.find(x => x.id === A.pilot)!.gnd, undefined);
});

test('SOS sans avoir décollé : sur la carte publique tout de suite, trace au sol comprise, même hors carte par choix', () => {
  const { svc, tick, at } = make();
  const dev = { device: 'pilote-sol2', secret: SECRET };
  const ground = (t0: number, n: number, lon: number) => Array.from({ length: n }, (_, i) => [t0 + i * 3, 45.8, lon + i * 0.0001, 500, 0, null, 0, 1]);
  const A = svc.ingest({ ...dev, pilot: { first: 'Léa', public: false }, points: ground(at() - 600, 20, 6.0) });
  const pid = Number(A.pilot);
  tick(5);
  svc.dayMap.refresh(at());
  assert.equal(svc.mapList().pilots.find(x => x.id === A.pilot), undefined, 'au sol sans alerte : pas sur la carte');
  assert.throws(() => svc.mapPilot(pid, null), /not-on-map/);
  svc.setStatus({ ...dev, state: 'sos' });
  const e = svc.mapList().pilots.find(x => x.id === A.pilot) as { last: number[]; tail?: number[][]; ground?: string; p: { status?: { state: string } } };
  assert.ok(e, 'en alerte : sur la carte, sans attendre un nouveau point');
  assert.equal(e.p.status?.state, 'sos');
  assert.equal(e.last[2], 6.0019, 'à son dernier point au sol');
  assert.equal(e.ground, 'foot');
  assert.ok((e.tail?.length ?? 0) > 1, 'avec sa trace au sol');
  const d = svc.mapPilot(pid, null);
  assert.ok(d.pts.some(f => f[2] === 6.0), 'la fiche montre sa trace au sol');
  // ses points suivants arrivent : toujours une seule fois sur la carte
  svc.ingest({ ...dev, points: ground(at(), 2, 6.01) });
  svc.dayMap.refresh(at());
  assert.equal(svc.mapList().pilots.filter(x => x.id === A.pilot).length, 1);
  // l'alerte annulée : il redevient privé
  svc.setStatus({ ...dev, state: 'none' });
  assert.equal(svc.mapList().pilots.find(x => x.id === A.pilot), undefined);
  assert.throws(() => svc.mapPilot(pid, null), /not-on-map/);
});

test('curseur trop vieux : image complète', () => {
  const { svc, tick, at } = make({ LIVE_WINDOW_MIN: '5' });
  svc.ingest({ device: 'pilote-old1', secret: SECRET, points: [[at(), 45.9, 6.1]] });
  const cursor = svc.live.seq;
  tick(400);
  svc.ingest({ device: 'pilote-old1', secret: SECRET, points: [[at(), 45.9, 6.2]] });
  svc.live.trim(at());
  assert.equal(svc.live.resumable(cursor - 1), false);
  assert.equal(svc.live.resumable(svc.live.seq), true);
});

test('bloqué : disparaît du direct, ses envois sont refusés', () => {
  const { svc, at } = make();
  const r = svc.ingest({ device: 'pilote-spam', secret: SECRET, points: [[at(), 45.9, 6.1]] });
  const sub = newSub(svc, null, 600, null, false);
  svc.live.collect(sub, at(), { snapshot: true });
  svc.block(Number(r.pilot), true);
  const u = svc.live.collect(sub, at());
  assert.deepEqual(u.pilots, [{ id: r.pilot, gone: true }]);
  assert.throws(() => svc.ingest({ device: 'pilote-spam', secret: SECRET, points: [] }), (e: HttpError) => e.code === 'blocked');
  const admin = newSub(svc, null, 600, null, true);
  assert.equal(svc.live.collect(admin, at(), { snapshot: true }).pilots[0].blocked, true);
});

test('oubli : le pilote efface tout', () => {
  const { svc, at } = make();
  svc.ingest({ device: 'pilote-rgpd', secret: SECRET, points: flight(at() - 30, 10) });
  svc.forget({ device: 'pilote-rgpd', secret: SECRET });
  assert.equal(svc.store.count().n, 0);
  assert.equal(svc.store.pilotByDevice('pilote-rgpd'), undefined);
  assert.equal(svc.live.pilots.size, 0);
});

test('historique : 72 h, puis effacé', () => {
  const { svc, tick, at } = make();
  svc.ingest({ device: 'pilote-72hh', secret: SECRET, points: flight(at() - 600, 100) });
  tick(71 * 3600);
  svc.maintain();
  assert.equal(svc.store.count().n, 100);
  tick(3600);
  svc.maintain();
  assert.equal(svc.store.count().n, 0);
  assert.equal(svc.live.pilots.size, 1, 'le profil reste (identifiant réservé)');
  tick(91 * 86400);
  svc.maintain();
  assert.equal(svc.live.pilots.size, 0, 'pilote oublié après 90 jours sans point');
});

test('place : au-delà de MAX_DB_MB les plus vieux points sont réécrits', () => {
  const { svc, at } = make({ MAX_DB_MB: '16' });
  // ≈ 16 Mo de points : 4 pilotes × 72 h à 1 point / 3 s ne tiendraient pas
  let t = at() - 70 * 3600;
  for (let k = 0; k < 60; k++) {
    for (let p = 0; p < 4; p++) svc.ingest({ device: `pilote-cap-${p}`, secret: SECRET, points: flight(t, 2000, 45 + p * 0.1, 6, 1) });
    t += 2000;
    if (svc.store.usedBytes() > 18 * 1048576) break;
  }
  const before = svc.store.count();
  assert.ok(svc.store.usedBytes() > 16 * 1048576, 'la base dépasse la limite');
  const m = svc.maintain();
  const after = svc.store.count();
  assert.ok(m.evicted > 0);
  assert.ok(svc.store.usedBytes() <= 16 * 1048576 * 0.96);
  assert.ok(after.t0! > before.t0!, 'les plus vieux sont partis');
  // la place libérée est réutilisée : le fichier ne grossit pas avec les points suivants
  const size = svc.store.fileBytes();
  for (let p = 0; p < 4; p++) svc.ingest({ device: `pilote-cap-${p}`, secret: SECRET, points: flight(t, 1000, 45 + p * 0.1, 6, 1) });
  assert.ok(svc.store.fileBytes() <= size * 1.02);
});

test('téléphone du pilote : batterie et signal gardés, montrés au lien de suivi, jamais aux autres logiciels', () => {
  const file = `${process.env.TEMP ?? '/tmp'}/opn-dev-${process.pid}.db`;
  const cfg = loadConfig({ DATA_DIR: '/tmp' });
  const svc = new Service(cfg, new Store(file));
  let now = T0;
  svc.clock = () => now;
  const dev = { device: 'tel-batterie-01', secret: SECRET };
  const token = 'A'.repeat(30);
  svc.ingest({ ...dev, points: flight(T0 - 30, 5), dev: { bat: 61.6, chg: false, net: 'cell', sig: 3, gen: '4g' } });
  svc.share({ ...dev, token });
  assert.deepEqual(svc.shared(token, null).dev, { t: T0, bat: 62, net: 'cell', sig: 3, gen: '4G' });
  // en Wi-Fi : pas de signal ; valeurs fausses ignorées
  now += 120;
  svc.ingest({ ...dev, points: [], dev: { bat: 140, chg: true, net: 'wifi', sig: 4, gen: '4G' } });
  assert.deepEqual(svc.shared(token, null).dev, { t: T0 + 120, chg: true, net: 'wifi' });
  svc.ingest({ ...dev, points: [], dev: 'x' });
  assert.equal(svc.shared(token, null).dev?.t, T0 + 120, 'rien d’utilisable : l’ancienne valeur reste');
  // un posé pas OK la donne aussi
  now += 120;
  svc.setStatus({ ...dev, state: 'sos', dev: { bat: 4, net: 'cell', sig: 0 } });
  assert.equal(svc.sosList().pilots[0].dev?.bat, 4);
  // jamais dans le profil des autres logiciels
  assert.equal(JSON.stringify([...svc.live.pilots.values()].map(p => p.profile)).includes('bat'), false);
  // après un redémarrage du serveur : la dernière valeur écrite sur le disque
  svc.store.db.close();
  const again = new Service(cfg, new Store(file));
  again.clock = () => now;
  assert.equal(again.shared(token, null).dev?.bat, 4);
  again.store.db.close();
  for (const f of [file, `${file}-wal`, `${file}-shm`]) rmSync(f, { force: true });
});
