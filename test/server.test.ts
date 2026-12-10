import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { WebSocket } from 'ws';
import { loadConfig, OBSTACLES_URL, SITES_URL } from '../src/config.ts';
import { cspOf } from '../src/http.ts';
import { start, type Running } from '../src/server.ts';

const KEY = 'cle-de-test-wsnav';
const ADMIN = 'admin-de-test-0123456789';
const SECRET = 'secret-de-test-0123456789';
let run: Running, base: string;

before(async () => {
  run = await start(loadConfig({ PORT: '0', HOST: '127.0.0.1', DATA_DIR: '/tmp/open-paragliders-network-test', APP_KEYS: `wsnav:${KEY}`, ADMIN_TOKEN: ADMIN, MIN_PUSH_EVERY: '0.5' }), ':memory:');
  base = `http://127.0.0.1:${run.port}`;
});
after(() => run.close());

const now = () => Math.floor(Date.now() / 1000);
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-App-Key': KEY, ...headers }, body: JSON.stringify(body) });
const get = (path: string, headers: Record<string, string> = { 'X-App-Key': KEY }) => fetch(base + path, { headers });

/** un client WebSocket qui range les messages reçus */
async function client(hello: Record<string, unknown>) {
  const ws = new WebSocket(base.replace('http', 'ws') + '/api/v1/ws');
  const inbox: any[] = [];
  const waiters: { pred: (m: any) => boolean; ok: (m: any) => void }[] = [];
  ws.on('message', d => {
    const m = JSON.parse(String(d));
    const w = waiters.findIndex(x => x.pred(m));
    if (w >= 0) waiters.splice(w, 1)[0].ok(m); else inbox.push(m);
  });
  await new Promise(ok => ws.once('open', ok));
  const next = (pred: (m: any) => boolean, ms = 4000) => {
    const i = inbox.findIndex(pred);
    if (i >= 0) return Promise.resolve(inbox.splice(i, 1)[0]);
    return new Promise<any>((ok, ko) => { waiters.push({ pred, ok }); setTimeout(() => ko(new Error('pas de message')), ms); });
  };
  ws.send(JSON.stringify({ op: 'hello', key: KEY, ...hello }));
  const welcome = await next(m => m.op === 'welcome' || m.op === 'err');
  return { ws, next, welcome, send: (m: unknown) => ws.send(JSON.stringify(m)) };
}

test('lien de suivi : un par pilote, l’ancien meurt, ni clé ni autre pilote', async () => {
  const me = { device: 'lien-de-suivi-1', secret: SECRET, pilot: { first: 'Inès', last: 'Roux', brand: 'Ozone', wing: 'Enzo 3' }, app: 'WS Nav 1.4' };
  const A = 'a'.repeat(24), B = 'b'.repeat(24), t = now() - 30;
  assert.equal((await post('/api/v1/share', { ...me, token: 'court' })).status, 400);
  assert.equal((await post('/api/v1/share', { ...me, token: A }, { 'X-App-Key': 'mauvaise' })).status, 401);
  assert.equal((await post('/api/v1/share', { ...me, token: A })).status, 200);
  await post('/api/v1/points', { ...me, points: [[t, 45.9, 6.1, 1500, 10, 90, 1], [t + 10, 45.91, 6.1, 1510, 10, 90, 1]] });
  await post('/api/v1/points', { device: 'lien-de-suivi-2', secret: SECRET, points: [[t, 46, 7, 2000, 10, 90, 1]] });

  // aucune clé : le jeton suffit, et il ne montre que son pilote, sans identifiant ni logiciel
  const r = await fetch(`${base}/api/v1/shared/${A}`), d = await r.json();
  assert.equal(r.status, 200);
  assert.deepEqual(d.p, { first: 'Inès', last: 'Roux', brand: 'Ozone', wing: 'Enzo 3', type: 'paraglider' });
  assert.equal(d.pts.length, 2);
  assert.ok(!/lien-de-suivi|WS Nav|pilot"/.test(JSON.stringify(d)));
  assert.equal((await (await fetch(`${base}/api/v1/shared/${A}?since=${t}`)).json()).pts.length, 1, 'seulement la suite');

  // redonner le même : rien ne change ; un autre pilote ne le prend pas
  assert.equal((await post('/api/v1/share', { ...me, token: A })).status, 200);
  assert.equal((await post('/api/v1/share', { device: 'lien-de-suivi-2', secret: SECRET, token: A })).status, 409);

  // régénéré : l'ancien cesse de marcher tout de suite, comme un jeton inconnu
  assert.equal((await post('/api/v1/share', { ...me, token: B })).status, 200);
  const old = await fetch(`${base}/api/v1/shared/${A}`);
  assert.equal(old.status, 404);
  assert.deepEqual(await old.json(), await (await fetch(`${base}/api/v1/shared/${'c'.repeat(24)}`)).json());
  assert.equal((await fetch(`${base}/api/v1/shared/${B}`)).status, 200);

  // la base n'a que l'empreinte, le jeton n'y est pas
  assert.ok(!JSON.stringify(run.svc.store.db.prepare('SELECT * FROM shares').all()).includes(B));
  const page = await fetch(`${base}/p/${B}`);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
  assert.match(String(page.headers.get('x-robots-tag')), /noindex/);
  assert.match(await page.text(), /track\.js/);

  // « oublie-moi » tue le lien ; le même jeton redonné plus tard le rétablit (profil oublié au bout de 90 jours)
  await post('/api/v1/forget', me);
  assert.equal((await fetch(`${base}/api/v1/shared/${B}`)).status, 404);
  assert.equal((await post('/api/v1/share', { ...me, token: B })).status, 200);
  assert.equal((await fetch(`${base}/api/v1/shared/${B}`)).status, 200);
});

test('posé pas OK : marqué sur la trace, public sur /sos, reçu sans nouveau point, annulé par le pilote', async () => {
  const me = { device: 'alerte-pilote-1', secret: SECRET, pilot: { first: 'Paul', last: 'Rey', wing: 'Rush 6' } };
  const t = now() - 20, token = 'd'.repeat(24);
  await post('/api/v1/points', { ...me, points: [[t, 45.5, 6.5, 1500, 0, 0, 0]] });
  await post('/api/v1/share', { ...me, token });
  assert.equal((await post('/api/v1/status', { ...me, state: 'autre' })).status, 400);
  assert.equal((await post('/api/v1/status', { ...me, state: 'sos' }, { 'X-App-Key': 'mauvaise' })).status, 401);
  const sub = await client({});
  sub.send({ op: 'sub', id: 9, center: [45.5, 6.5], radius: 20, every: 0.5 });
  await sub.next(m => m.op === 'upd' && m.id === 9);

  // personne à l'écoute d'autre chose : pas de point, et l'alerte arrive quand même
  assert.equal((await post('/api/v1/status', { ...me, state: 'sos', t: t + 5, lat: 45.51, lon: 6.51, alt: 1450 })).status, 200);
  const u = await sub.next(m => m.op === 'upd' && m.pilots.some((p: any) => p.p?.status?.state === 'sos'));
  assert.deepEqual(u.pilots.find((p: any) => p.p?.status).p.status, { state: 'sos', t: t + 5, lat: 45.51, lon: 6.51, alt: 1450 });

  // public, sans clé : le pilote, sa position, pas son appareil ni son logiciel
  const list = await (await fetch(base + '/api/v1/sos')).json();
  const mine = list.pilots.find((p: any) => p.p.first === 'Paul');
  assert.equal(mine.lat, 45.51);
  assert.ok(!JSON.stringify(list).includes('alerte-pilote'));
  assert.equal((await fetch(base + '/sos')).status, 200);
  assert.equal((await (await fetch(`${base}/api/v1/shared/${token}`)).json()).status.state, 'sos');

  // posé OK : plus sur la page publique, toujours sur la trace
  await post('/api/v1/status', { ...me, state: 'ok', t: t + 9 });
  assert.equal((await (await fetch(base + '/api/v1/sos')).json()).pilots.some((p: any) => p.p.first === 'Paul'), false);
  const ok = (await (await fetch(`${base}/api/v1/shared/${token}`)).json()).status;
  assert.equal(ok.state, 'ok');
  assert.equal(ok.lat, 45.5, 'sans position : son dernier point');

  // il redécolle : plus rien, et un profil modifié ne ramène pas l'état
  await post('/api/v1/status', { ...me, state: 'none' });
  assert.equal((await (await fetch(`${base}/api/v1/shared/${token}`)).json()).status, undefined);
  sub.ws.close();

  // le back-office retire une alerte, et un pilote bloqué n'apparaît pas
  await post('/api/v1/status', { ...me, state: 'sos' });
  const h = { Authorization: `Bearer ${ADMIN}` };
  const id = (await (await get('/api/v1/admin/pilots', h)).json()).pilots.find((p: any) => p.p.first === 'Paul').id;
  assert.equal((await post(`/api/v1/admin/pilots/${id}/clear`, {}, h)).status, 200);
  assert.equal((await (await fetch(base + '/api/v1/sos')).json()).pilots.some((p: any) => p.p.first === 'Paul'), false);
});

test('identifiants sur les autres réseaux : visibles des logiciels, pas du lien de suivi', async () => {
  const me = { device: 'ids-pilote-1', secret: SECRET, pilot: { first: 'Inès', ids: { FLARM: 'DD1234', puretrack: 'abc', 'x y': 'non', vide: '' } } };
  const token = 'e'.repeat(24);
  await post('/api/v1/points', { ...me, points: [[now() - 5, 44, 5, 1000, 0, 0, 0]] });
  await post('/api/v1/share', { ...me, token });
  const id = (await (await post('/api/v1/pilot', me)).json()).pilot;
  assert.deepEqual((await (await get(`/api/v1/pilots/${id}`)).json()).p.ids, { flarm: 'DD1234', puretrack: 'abc' });
  assert.equal((await (await fetch(`${base}/api/v1/shared/${token}`)).json()).p.ids, undefined);
  // un champ absent garde sa valeur, une liste vide efface
  await post('/api/v1/pilot', { ...me, pilot: { wing: 'Zeno' } });
  assert.deepEqual((await (await get(`/api/v1/pilots/${id}`)).json()).p.ids, { flarm: 'DD1234', puretrack: 'abc' });
  await post('/api/v1/pilot', { ...me, pilot: { ids: {} } });
  assert.equal((await (await get(`/api/v1/pilots/${id}`)).json()).p.ids, undefined);
});

test('logiciels au back-office : clé montrée une fois, renouvelée, révoquée, connexions coupées', async () => {
  const h = { Authorization: `Bearer ${ADMIN}` };
  assert.equal((await get('/api/v1/admin/apps', {})).status, 401);
  const made = await (await post('/api/v1/admin/apps', { name: 'XCTrack', contact: 'dev@xc.test' }, h)).json();
  assert.match(made.key, /^opn_/);
  assert.equal((await post('/api/v1/admin/apps', { name: 'XCTrack' }, h)).status, 400, 'nom déjà pris');
  assert.equal((await get('/api/v1/live', { 'X-App-Key': made.key })).status, 200);

  // jamais la clé ni son empreinte dans la liste ; les requêtes comptées
  const list = await (await get('/api/v1/admin/apps', h)).json();
  const row = list.apps.find((a: any) => a.name === 'XCTrack');
  assert.ok(row.requests >= 1 && row.seen > 0);
  assert.ok(!JSON.stringify(list).includes(made.key) && !('hash' in row));
  assert.ok(list.apps.some((a: any) => a.name === 'wsnav' && a.source === 'env'));

  // une connexion ouverte tombe à la révocation
  const c = await client({ key: made.key });
  assert.equal(c.welcome.op, 'welcome');
  const closed = new Promise<number>(ok => c.ws.once('close', code => ok(code)));
  assert.equal((await post(`/api/v1/admin/apps/${made.id}/revoke`, {}, h)).status, 200);
  assert.equal(await closed, 4001);
  assert.equal((await get('/api/v1/live', { 'X-App-Key': made.key })).status, 401);
  await post(`/api/v1/admin/apps/${made.id}/restore`, {}, h);
  assert.equal((await get('/api/v1/live', { 'X-App-Key': made.key })).status, 200);

  // nouvelle clé : l'ancienne meurt tout de suite
  const next = await (await post(`/api/v1/admin/apps/${made.id}/rotate`, {}, h)).json();
  assert.equal((await get('/api/v1/live', { 'X-App-Key': made.key })).status, 401);
  assert.equal((await get('/api/v1/live', { 'X-App-Key': next.key })).status, 200);
  const audit = (await (await get('/api/v1/admin/audit', h)).json()).audit.map((a: any) => a.action);
  assert.ok(audit.includes('logiciel révoqué') && audit.includes('clé renouvelée'));
  assert.equal((await post(`/api/v1/admin/apps/${made.id}/delete`, {}, h)).status, 200);
});

test('appareil banni : plus d’envoi, même effacé, mais il peut effacer ses données', async () => {
  const h = { Authorization: `Bearer ${ADMIN}` };
  const me = { device: 'banni-pilote-1', secret: SECRET, pilot: { first: 'Banni' } };
  const r = await (await post('/api/v1/points', { ...me, points: [[now() - 5, 44, 5, 1000, 0, 0, 0]] })).json();
  await post(`/api/v1/admin/pilots/${r.pilot}/block`, { blocked: true, reason: 'test' }, h);
  assert.equal((await post('/api/v1/points', { ...me, points: [[now() - 2, 44, 5, 1000, 0, 0, 0]] })).status, 403);
  assert.equal((await post('/api/v1/forget', me)).status, 200, 'le droit d’effacer reste');
  assert.equal((await post('/api/v1/points', { ...me, points: [[now() - 1, 44, 5, 1000, 0, 0, 0]] })).status, 403, 'effacé, il reste banni');
  const bans = (await (await get('/api/v1/admin/bans', h)).json()).bans;
  assert.ok(bans.some((b: any) => b.value === me.device && b.reason === 'test'));
  await post('/api/v1/admin/bans/lift', { kind: 'device', value: me.device }, h);
  assert.equal((await post('/api/v1/points', { ...me, points: [[now() - 1, 44, 5, 1000, 0, 0, 0]] })).status, 200);
});

test('sécurité des réponses : CSP, pas de CORS au back-office, pas de sortie de public/, adresse du proxy', async () => {
  const h = { Authorization: `Bearer ${ADMIN}` };
  assert.match(String((await fetch(base + '/admin/')).headers.get('content-security-policy')), /frame-ancestors 'none'/);
  assert.equal((await get('/api/v1/admin/stats', h)).headers.get('access-control-allow-origin'), null);
  assert.equal((await fetch(base + '/api/v1/admin/stats', { method: 'OPTIONS' })).headers.get('access-control-allow-origin'), null);
  assert.equal((await get('/api/v1/live')).headers.get('access-control-allow-origin'), '*');
  assert.notEqual((await fetch(base + '/..%2f..%2fpackage.json')).status, 200);
  const { clientIp } = await import('../src/http.ts');
  const req = (xff: string) => ({ headers: { 'x-forwarded-for': xff }, socket: { remoteAddress: '10.0.0.1' } }) as any;
  assert.equal(clientIp(req('1.1.1.1, 2.2.2.2'), true), '2.2.2.2', 'la première est choisie par le client');
  assert.equal(clientIp(req('1.1.1.1'), false), '10.0.0.1', 'sans proxy de confiance, l’en-tête ne compte pas');
});

test('fichiers des pages : compressés d’avance, ETag et 304, MapLibre gardé un an', async () => {
  const js = await fetch(base + '/lib/basemap.js', { headers: { 'Accept-Encoding': 'br, gzip' } });
  assert.equal(js.status, 200);
  assert.equal(js.headers.get('content-encoding'), 'br');
  assert.equal(js.headers.get('cache-control'), 'no-cache');
  assert.match(await js.text(), /function addLoading/);
  const etag = String(js.headers.get('etag'));
  assert.match(etag, /^"[\w-]{22}"$/);
  const again = await fetch(base + '/lib/basemap.js', { headers: { 'If-None-Match': etag } });
  assert.equal(again.status, 304);
  const gz = await fetch(base + '/live/', { headers: { 'Accept-Encoding': 'gzip' } });
  assert.equal(gz.headers.get('content-encoding'), 'gzip');
  assert.match(String(gz.headers.get('content-security-policy')), /default-src/);
  const vendor = await fetch(base + '/vendor/maplibre-gl-6.20.0/maplibre-gl.css', { method: 'HEAD' });
  assert.equal(vendor.status, 200);
  assert.match(String(vendor.headers.get('cache-control')), /max-age=31536000, immutable/);
});

test('clé de logiciel exigée', async () => {
  assert.equal((await get('/api/v1/live', {})).status, 401);
  assert.equal((await get('/api/v1')).status, 200, 'la description reste ouverte');
  assert.equal((await get('/api/v1/live', { 'X-WSNav-Key': KEY })).status, 200, 'en-tête des serveurs WeSoar');
  const info = await (await get('/api/v1')).json();
  assert.equal(info.protocol, 1);
  assert.equal(info.legal, undefined, 'sans LEGAL_URL, pas de lien');
});

test('mentions légales et confidentialité de l’exploitant dans GET /api/v1, en https seulement', () => {
  const cfg = loadConfig({ LEGAL_URL: 'https://example.org/mentions/', PRIVACY_URL: 'http://example.org/privacy' });
  assert.equal(cfg.legalUrl, 'https://example.org/mentions/');
  assert.equal(cfg.privacyUrl, '', 'une adresse http est refusée');
});

test('obstacles de la carte publique : ceux de WeSoar par défaut, une autre adresse https, ou aucun', () => {
  assert.equal(loadConfig({}).obstaclesUrl, OBSTACLES_URL);
  assert.equal(loadConfig({ OBSTACLES_URL: 'https://example.org/cells' }).obstaclesUrl, 'https://example.org/cells/');
  assert.equal(loadConfig({ OBSTACLES_URL: 'off' }).obstaclesUrl, '');
  assert.equal(loadConfig({ OBSTACLES_URL: 'http://example.org/cells/' }).obstaclesUrl, '');
  assert.match(cspOf('https://example.org/cells/'), /connect-src [^;]* https:\/\/example\.org;/, 'les pages peuvent lire les paquets');
  assert.doesNotMatch(cspOf(''), /example/);
  // le fond de carte de l'appli (tuiles et polices de nav.wesoar.fr) ; OpenFreeMap n'y est plus
  assert.match(cspOf(''), /connect-src [^;]*https:\/\/nav\.wesoar\.fr[ ;]/);
  assert.doesNotMatch(cspOf(''), /openfreemap/);
});

test('décollages et atterrissages des cartes : ceux de WeSoar par défaut, une autre adresse https, ou aucun', () => {
  assert.equal(loadConfig({}).sitesUrl, SITES_URL);
  assert.equal(loadConfig({ SITES_URL: 'https://example.net/sites' }).sitesUrl, 'https://example.net/sites/');
  assert.equal(loadConfig({ SITES_URL: 'off' }).sitesUrl, '');
  const csp = cspOf('https://example.org/cells/', 'https://example.net/sites/');
  assert.match(csp, /connect-src [^;]* https:\/\/example\.org https:\/\/example\.net;/, 'les pages peuvent lire les deux');
  assert.equal(cspOf(OBSTACLES_URL, SITES_URL).match(/nav\.wesoar\.fr/g)?.length, 1, 'une même origine une fois (celle du fond de carte aussi)');
});

test('HTTP : envoi, doublons, direct, suite avec since, GeoJSON, trace', async () => {
  const t = now();
  const pts = Array.from({ length: 20 }, (_, i) => [t - 60 + i * 3, 45.9, 6.1 + i * 0.001, 1500, 10, 90, 1]);
  const r = await (await post('/api/v1/points', { device: 'wsnav-http01', secret: SECRET, app: 'WS Nav 1.4', pilot: { first: 'Alex', last: 'Pereira', wing: 'Zeno 2' }, points: pts })).json();
  assert.equal(r.stored, 20);
  const again = await (await post('/api/v1/points', { device: 'wsnav-http01', secret: SECRET, points: pts })).json();
  assert.equal(again.dup, 20);

  const snap = await (await get('/api/v1/live?center=45.9,6.1&radius=50&trail=600')).json();
  const me = snap.pilots.find((p: any) => p.id === r.pilot);
  assert.equal(me.pts.length, 20);
  assert.equal(me.p.wing, 'Zeno 2');

  // la suite : seulement le point nouveau
  await post('/api/v1/points', { device: 'wsnav-http01', secret: SECRET, points: [[t, 45.9, 6.2, 1600]] });
  const d = await (await get(`/api/v1/live?center=45.9,6.1&radius=50&since=${snap.seq}`)).json();
  assert.deepEqual(d.pilots.find((p: any) => p.id === r.pilot).pts.map((x: number[]) => x[0]), [t]);
  assert.equal((await (await get('/api/v1/live?since=1')).json()).reset, undefined);

  const gj = await (await get('/api/v1/live.geojson?bbox=5,45,7,47')).json();
  assert.equal(gj.type, 'FeatureCollection');
  assert.ok(gj.features.some((f: any) => f.geometry.type === 'LineString' && f.properties.name === 'Alex Pereira'));

  const tr = await (await get(`/api/v1/pilots/${r.pilot}/track`)).json();
  assert.equal(tr.pts.length, 21);
});

test('HTTP : corps compressé en gzip (gros arriéré après une coupure)', async () => {
  const t = now();
  const pts = Array.from({ length: 2400 }, (_, i) => [t - 7200 + i * 3, 46, 7 + i * 1e-4, 2000]);
  const res = await fetch(base + '/api/v1/points', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip', 'X-App-Key': KEY },
    body: gzipSync(JSON.stringify({ device: 'wsnav-gzip01', secret: SECRET, points: pts })),
  });
  assert.equal((await res.json()).stored, 2400);
});

test('WebSocket : envoi par la connexion, réception en direct d’un autre pilote', async () => {
  const watcher = await client({ app: 'test' });
  assert.equal(watcher.welcome.op, 'welcome');
  watcher.send({ op: 'sub', id: 1, center: [44.5, 5.5], radius: 30, trail: 600, every: 0.5 });
  const first = await watcher.next(m => m.op === 'upd' && m.id === 1);
  assert.deepEqual(first.pilots, []);

  const pilot = await client({ device: 'wsnav-ws0001', secret: SECRET, app: 'WS Nav', pilot: { first: 'Zoé', last: 'Martin', wing: 'Enzo 3' } });
  assert.ok(pilot.welcome.pilot);
  const t = now();
  pilot.send({ op: 'pts', id: 7, pts: [[t - 6, 44.5, 5.5, 1000], [t - 3, 44.5, 5.501, 1001]] });
  const ack = await pilot.next(m => m.op === 'ack' && m.id === 7);
  assert.equal(ack.stored, 2);

  const u = await watcher.next(m => m.op === 'upd' && m.pilots.length);
  assert.equal(u.pilots[0].trail, true);
  assert.equal(u.pilots[0].p.first, 'Zoé');
  assert.equal(u.pilots[0].pts.length, 2);

  pilot.send({ op: 'pts', id: 8, pts: [[t, 44.5, 5.502, 1002]] });
  const u2 = await watcher.next(m => m.op === 'upd' && m.pilots.length);
  assert.equal(u2.pilots[0].pts.length, 1);
  assert.equal(u2.pilots[0].p, undefined);

  // coupure du spectateur : il revient avec son curseur, reçoit les 2 points manqués
  watcher.ws.close();
  pilot.send({ op: 'pts', id: 9, pts: [[t + 1, 44.5, 5.503, 1003], [t + 2, 44.5, 5.504, 1004]] });
  await pilot.next(m => m.op === 'ack' && m.id === 9);
  const back = await client({});
  back.send({ op: 'sub', id: 2, center: [44.5, 5.5], radius: 30, since: u2.seq });
  const r = await back.next(m => m.op === 'upd' && m.id === 2);
  assert.equal(r.reset, undefined);
  assert.deepEqual(r.pilots[0].pts.map((x: number[]) => x[0]), [t + 1, t + 2]);

  back.send({ op: 'ping', t: 42 });
  assert.equal((await back.next(m => m.op === 'pong')).t, 42);
  pilot.ws.close(); back.ws.close();
});

test('WebSocket : mauvaise clé, opération inconnue', async () => {
  const ws = new WebSocket(base.replace('http', 'ws') + '/api/v1/ws');
  await new Promise(ok => ws.once('open', ok));
  ws.send(JSON.stringify({ op: 'hello', key: 'mauvaise' }));
  const code = await new Promise(ok => ws.once('close', c => ok(c)));
  assert.equal(code, 4001);
  const c = await client({});
  c.send({ op: 'danse' });
  assert.equal((await c.next(m => m.op === 'err')).code, 'unknown-op');
  c.ws.close();
});

test('LiveTrack24 (XCSoar, LK8000)', async () => {
  const lt = (q: string) => fetch(`${base}/track.php?${q}`).then(r => r.text());
  const id = await fetch(`${base}/client.php?op=login&user=jdupont&pass=motdepasse`).then(r => r.text());
  assert.match(id, /^[1-9]\d*$/);
  assert.equal(await fetch(`${base}/client.php?op=login&user=jdupont&pass=autre`).then(r => r.text()), '0');
  assert.equal(await lt('leolive=2&sid=2147483999&pid=1&client=XCSoar&v=7.43&user=jdupont&pass=motdepasse&phone=x&gps=x&trk1=5&vtype=1&vname=Ozone%20Rush%206'), 'OK');
  const t = now();
  assert.equal(await lt(`leolive=4&sid=2147483999&pid=2&lat=45.1&lon=5.9&alt=2100&sog=36&cog=180&tm=${t}`), 'OK');
  assert.equal(await lt('leolive=3&sid=2147483999&pid=3&prid=0'), 'OK');
  const snap = await (await get('/api/v1/live?bbox=5.5,44.9,6.3,45.3')).json();
  const p = snap.pilots.find((x: any) => x.id === id);
  assert.equal(p.p.wing, 'Ozone Rush 6');
  assert.equal(p.p.app, 'XCSoar 7.43');
  assert.deepEqual(p.pts[0], [t, 45.1, 5.9, 2100, 10, 180, null]);
});

test('back-office : mot de passe, traces, blocage', async () => {
  assert.equal((await get('/api/v1/admin/stats', {})).status, 401);
  const h = { Authorization: `Bearer ${ADMIN}` };
  const stats = await (await get('/api/v1/admin/stats', h)).json();
  assert.ok(stats.points > 0);
  const tr = await (await get(`/api/v1/admin/tracks?from=${now() - 3 * 3600}`, h)).json();
  assert.ok(tr.pilots.length >= 3);
  const list = await (await get('/api/v1/admin/pilots', h)).json();
  const zoe = list.pilots.find((p: any) => p.p.first === 'Zoé');
  assert.equal((await post(`/api/v1/admin/pilots/${zoe.id}/block`, { blocked: true }, h)).status, 200);
  const snap = await (await get('/api/v1/live')).json();
  assert.equal(snap.pilots.find((p: any) => p.id === zoe.id), undefined);
  // comme le back-office : le mot de passe, sans clé de logiciel
  const admin = await client({ key: undefined, admin: ADMIN });
  assert.equal(admin.welcome.op, 'welcome');
  admin.send({ op: 'sub', id: 3 });
  const u = await admin.next(m => m.op === 'upd' && m.id === 3);
  assert.equal(u.pilots.find((p: any) => p.id === zoe.id)?.blocked, true);
  admin.ws.close();
  assert.equal((await fetch(base + '/admin/')).status, 200);
});

test('back-office : les pilotes au sol aussi (points gnd), en direct par admin/ground?since', async () => {
  const h = { Authorization: `Bearer ${ADMIN}` };
  const me = { device: 'bo-au-sol-1', secret: SECRET, pilot: { first: 'Gaël', last: 'Sol' } }, t = now() - 60;
  const r = await (await post('/api/v1/points', { ...me, points: [[t, 45.7, 6.7, 1800, 0, 0, 0, 1]] })).json();
  const tr = await (await get(`/api/v1/admin/tracks?from=${now() - 3600}`, h)).json();
  assert.deepEqual(tr.pilots.find((p: any) => p.id === r.pilot)?.pts, [[t, 45.7, 6.7, 1800, 0, 0, 0, 1]], 'pas encore décollé : vu au back-office');
  const list = await (await get(`/api/v1/admin/pilots?from=${now() - 3600}`, h)).json();
  const row = list.pilots.find((p: any) => p.id === r.pilot);
  assert.equal(row.n, 1);
  assert.equal(row.last[0], t);
  assert.equal((await (await get('/api/v1/live')).json()).pilots.find((p: any) => p.id === r.pilot), undefined, 'toujours privé ailleurs');
  // la suite au sol, que le direct n'envoie pas
  await post('/api/v1/points', { ...me, points: [[t + 30, 45.701, 6.7, 1800, 1, 0, 0, 1]] });
  const g = await (await get(`/api/v1/admin/ground?since=${tr.gseq}`, h)).json();
  assert.deepEqual(g.pilots.find((p: any) => p.id === r.pilot)?.pts, [[t + 30, 45.701, 6.7, 1800, 1, 0, 0, 1]]);
  assert.equal(g.pilots.find((p: any) => p.id === r.pilot).p.first, 'Gaël');
  assert.deepEqual((await (await get(`/api/v1/admin/ground?since=${g.gseq}`, h)).json()).pilots, []);
  const one = await (await get(`/api/v1/admin/track/${r.pilot}?from=${now() - 3600}`, h)).json();
  assert.equal(one.pts.length, 2);
});

test('accès en lecture (un organisme) : les vols, pilotes cachés compris ; ni sol, ni appareil, ni bloqué, ni action', async () => {
  const h = { Authorization: `Bearer ${ADMIN}` }, t = now() - 120;
  const air = { device: 'lecture-vol', secret: SECRET, pilot: { first: 'Vol', last: 'Caché', public: false } };
  const gnd = { device: 'lecture-sol', secret: SECRET, pilot: { first: 'Au', last: 'Sol' } };
  const bad = { device: 'lecture-bloque', secret: SECRET, pilot: { first: 'Bloqué' } };
  const a = await (await post('/api/v1/points', { ...air, points: [[t, 45.5, 6.5, 2000, 10, 90, 1], [t + 1, 45.5, 6.5001, 2001, 10, 90, 1, 1]] })).json();
  const g = await (await post('/api/v1/points', { ...gnd, points: [[t, 45.6, 6.6, 900, 0, 0, 0, 1]] })).json();
  const b = await (await post('/api/v1/points', { ...bad, points: [[t, 45.7, 6.7, 2100, 10, 90, 1]] })).json();
  await post(`/api/v1/admin/pilots/${b.pilot}/block`, { blocked: true }, h);

  const made = await (await post('/api/v1/admin/readers', { name: 'FFVL', contact: 'contact@ffvl.test' }, h)).json();
  assert.match(made.key, /^opr_/);
  const rh = { Authorization: `Bearer ${made.key}` };
  assert.equal((await (await get('/api/v1/admin/stats', rh)).json()).reader, 'FFVL');
  const tr = await (await get(`/api/v1/admin/tracks?from=${now() - 3600}`, rh)).json();
  assert.deepEqual(tr.pilots.find((p: any) => p.id === a.pilot)?.pts, [[t, 45.5, 6.5, 2000, 10, 90, 1]], 'en vol, caché de la carte publique : vu ; son point au sol : non');
  assert.equal(tr.pilots.find((p: any) => p.id === g.pilot), undefined, 'au sol seulement : rien');
  assert.equal(tr.pilots.find((p: any) => p.id === b.pilot), undefined, 'bloqué : rien');
  const list = await (await get(`/api/v1/admin/pilots?from=${now() - 3600}`, rh)).json();
  const row = list.pilots.find((p: any) => p.id === a.pilot);
  assert.equal(row.n, 1);
  assert.ok(!JSON.stringify(list).includes('lecture-'), 'aucun identifiant d’appareil');
  assert.equal(list.pilots.find((p: any) => p.id === g.pilot || p.id === b.pilot), undefined);
  assert.equal((await (await get(`/api/v1/admin/track/${a.pilot}?from=${now() - 3600}`, rh)).json()).pts.length, 1);
  assert.equal((await get(`/api/v1/admin/track/${b.pilot}`, rh)).status, 404);
  for (const path of ['ground', 'apps', 'readers', 'bans', 'audit']) assert.equal((await get(`/api/v1/admin/${path}`, rh)).status, 403, path);
  assert.equal((await post(`/api/v1/admin/pilots/${a.pilot}/delete`, {}, rh)).status, 403);
  assert.equal((await post('/api/v1/admin/readers', { name: 'Autre' }, rh)).status, 403);

  // en direct comme le back-office, sans les bloqués
  const ws = await client({ key: undefined, admin: made.key });
  assert.equal(ws.welcome.reader, true);
  ws.send({ op: 'sub', id: 4 });
  const u = await ws.next(m => m.op === 'upd' && m.id === 4);
  assert.ok(u.pilots.some((p: any) => p.id === a.pilot));
  assert.equal(u.pilots.find((p: any) => p.id === b.pilot), undefined);

  // retiré : refusé, et sa page ouverte coupée
  const closed = new Promise(ok => ws.ws.once('close', ok));
  assert.equal((await post(`/api/v1/admin/readers/${made.id}/revoke`, {}, h)).status, 200);
  await closed;
  assert.equal((await get('/api/v1/admin/stats', rh)).status, 401);
  const ffvl = (await (await get('/api/v1/admin/readers', h)).json()).readers.find((r: any) => r.name === 'FFVL');
  assert.equal(ffvl.revoked, true);
  assert.ok(ffvl.requests >= 8 && !('hash' in ffvl));
  const audit = (await (await get('/api/v1/admin/audit', h)).json()).audit.map((x: any) => x.action);
  assert.ok(audit.includes('accès en lecture créé') && audit.includes('accès en lecture retiré'));
  await post(`/api/v1/admin/pilots/${b.pilot}/block`, { blocked: false }, h);
});

test('carte publique : vols du jour sans clé, dernier vol seulement, pilote caché absent ; lien de suivi : tout l’historique', async () => {
  // à la longitude où il est midi au soleil : le jour solaire ne change pas pendant le test
  const t = now(), lon = (((12 - (t % 86400) / 3600) * 15 + 540) % 360) - 180, lat = 45.9;
  const leg = (t0: number, n: number, dLat: number, dLon: number, from: [number, number]) =>
    Array.from({ length: n }, (_, i) => [t0 + i * 5, from[0] + dLat * (i + 1), from[1] + dLon * (i + 1), 1500, 10, 90, 0.5]);
  // premier vol, 10 min posé, second vol (un aller de ~5,5 km vers l'est)
  const v1 = leg(t - 1850, 120, 0.0004, 0, [lat, lon]);
  const end1 = v1.at(-1)!;
  const ground = Array.from({ length: 120 }, (_, i) => [end1[0] + 5 * (i + 1), end1[1], end1[2], 600, 0.2, 0, 0]);
  const v2 = leg(ground.at(-1)![0] + 5, 120, 0, 0.0006, [end1[1], end1[2]]);
  const me = { device: 'carte-publique-1', secret: SECRET, pilot: { first: 'Léa', last: 'Carte', wing: 'Rush 6' }, app: 'WS Nav 1.4' };
  assert.equal((await post('/api/v1/points', { ...me, points: [...v1, ...ground, ...v2] })).status, 200);
  await post('/api/v1/points', { device: 'carte-publique-2', secret: SECRET, pilot: { first: 'Caché', public: false }, points: leg(t - 600, 60, 0.0004, 0, [lat, lon]) });
  const A = 'm'.repeat(24);
  assert.equal((await post('/api/v1/share', { ...me, token: A })).status, 200);
  run.svc.dayMap.refresh(now(), 5000);

  const r = await fetch(base + '/api/v1/map');
  assert.equal(r.status, 200, 'sans clé');
  const d = await r.json(), lea = d.pilots.find((p: any) => p.p.first === 'Léa');
  assert.ok(lea && !d.pilots.some((p: any) => p.p.first === 'Caché'));
  assert.equal(lea.flight.t0, v2[0][0] - 5, 'le second vol part du dernier point au sol');
  assert.ok(lea.flight.km > 4 && lea.flight.km < 7, String(lea.flight.km));
  assert.ok(lea.tail?.length > 1, 'en vol : sa traîne');
  assert.ok(!/carte-publique|WS Nav|ids|"app"/.test(JSON.stringify(d)), 'ni appareil, ni logiciel, ni identifiants');

  const one = await (await fetch(`${base}/api/v1/map/${lea.id}`)).json();
  assert.equal(one.t0, lea.flight.t0);
  assert.ok(one.pts[0][0] >= one.t0 && one.pts.length > 50 && one.pts.length <= 125, String(one.pts.length));
  assert.equal((await (await fetch(`${base}/api/v1/map/${lea.id}?since=${v2.at(-2)![0]}`)).json()).pts.length, 1);
  const hidden = d.pilots.length ? (await (await get('/api/v1/live?trail=3600')).json()).pilots.find((p: any) => p.p?.first === 'Caché') : null;
  assert.ok(hidden, 'caché de la carte, pas des logiciels');
  assert.equal((await fetch(`${base}/api/v1/map/${hidden.id}`)).status, 404);
  // un profil sans le champ le garde caché ; public: true le remet
  await post('/api/v1/pilot', { device: 'carte-publique-2', secret: SECRET, pilot: { wing: 'Alpina 4' } });
  assert.equal((await fetch(`${base}/api/v1/map/${hidden.id}`)).status, 404);
  await post('/api/v1/pilot', { device: 'carte-publique-2', secret: SECRET, pilot: { public: true } });
  run.svc.dayMap.refresh(now(), 5000);
  assert.equal((await fetch(`${base}/api/v1/map/${hidden.id}`)).status, 200);

  // le lien de suivi montre les deux vols, et ce qui les sépare
  const sh = await (await fetch(`${base}/api/v1/shared/${A}`)).json();
  assert.ok(sh.pts[0][0] <= v1[0][0] && sh.pts.at(-1)[0] === v2.at(-1)![0]);
  // la page publique
  const page = await fetch(base + '/');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<html/);
});

test('recherche de pilotes par le nom : clé, 3 lettres, accents, sans position, ni bloqué ni caché ni silencieux', async () => {
  const mk = (n: number, pilot: Record<string, unknown>) => ({ device: `recherche-${n}`, secret: SECRET, pilot });
  const a = mk(1, { first: 'Zébulon', last: 'Quéméner', brand: 'Gin', wing: 'Leopard', ids: { flarm: 'DDA001', puretrack: 'pt-zeb', xcontest: 'zeb' } });
  const b = mk(2, { first: 'Zebulon', last: 'Quemener-Dupré' });
  const c = mk(3, { first: 'Zébulon', last: 'Quéméner', public: false });
  const d = mk(4, { first: 'Zébulon', last: 'Quéméner' });
  await post('/api/v1/points', { ...a, points: [[now() - 5, 44.1, 5.1, 1000, 10, 0, 0]] });
  for (const x of [b, c, d]) await post('/api/v1/pilot', x);
  const idOf = async (x: typeof a) => (await (await post('/api/v1/pilot', x)).json()).pilot as string;
  const [ia, ib, ic, id] = [await idOf(a), await idOf(b), await idOf(c), await idOf(d)];
  run.svc.block(Number(id), true);

  assert.equal((await get('/api/v1/pilots?q=zeb', {})).status, 401, 'clé exigée');
  const short = await get('/api/v1/pilots?q=z%20q');
  assert.equal(short.status, 400);
  assert.equal((await short.json()).error, 'bad-query');

  const r = await (await get('/api/v1/pilots?q=ZEB%20quem')).json();
  assert.deepEqual(r.pilots.map((x: any) => x.id).sort(), [ia, ib].sort(), 'ni caché ni bloqué');
  const x = r.pilots.find((p: any) => p.id === ia);
  assert.deepEqual(x.p, { first: 'Zébulon', last: 'Quéméner', brand: 'Gin', wing: 'Leopard', type: 'paraglider', ids: { flarm: 'DDA001' } }, 'des identifiants, ceux des radios seulement');
  assert.equal(r.more, undefined);
  assert.equal(x.seen % 3600, 0, 'vu à l’heure près');
  assert.ok(x.seen <= now() && x.seen > now() - 7200);
  assert.ok(!/"lat"|"lon"|"pts"|recherche-|"app"/.test(JSON.stringify(r)), 'ni position, ni appareil, ni logiciel');
  // chaque mot tapé commence un mot du nom
  assert.deepEqual((await (await get('/api/v1/pilots?q=dupre')).json()).pilots.map((p: any) => p.id), [ib]);
  assert.deepEqual((await (await get('/api/v1/pilots?q=ulon')).json()).pilots, []);
  // ni le pilote caché, ni le bloqué par leur id
  assert.equal((await get(`/api/v1/pilots/${ic}`)).status, 404);
  assert.equal((await get(`/api/v1/pilots/${id}/track`)).status, 404);
  assert.equal((await get(`/api/v1/pilots/${ia}`)).status, 200);
  // trop de pilotes trouvés : les plus récents gardés, et « more »
  const one = run.svc.searchPilots('zeb quem', 1);
  assert.equal(one.pilots.length, 1);
  assert.equal(one.more, true);
  // a coupé le partage : son logiciel dit public: false, il disparaît aussitôt de la recherche et de /pilots/{id}
  await post('/api/v1/pilot', { ...a, pilot: { public: false } });
  assert.deepEqual((await (await get('/api/v1/pilots?q=ZEB%20quem')).json()).pilots.map((x: any) => x.id), [ib]);
  assert.equal((await get(`/api/v1/pilots/${ia}`)).status, 404);
  assert.equal((await get(`/api/v1/pilots/${ia}/track`)).status, 404);
  // de retour, puis silencieux plus d'un jour (gardé 90 jours) : plus trouvé, plus lu
  await post('/api/v1/pilot', { ...a, pilot: { public: true } });
  assert.equal((await get(`/api/v1/pilots/${ia}`)).status, 200);
  run.svc.store.touch(Number(ia), now() - 86400 - 60);
  run.svc.store.touch(Number(ib), now() - 86400 - 60);
  assert.deepEqual((await (await get('/api/v1/pilots?q=ZEB%20quem')).json()).pilots, []);
  assert.equal((await get(`/api/v1/pilots/${ia}`)).status, 404);
  assert.equal((await get(`/api/v1/pilots/${ia}/track`)).status, 404);
});
