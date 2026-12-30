import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { Airspaces, countriesFor, kindOf, readyZones } from '../src/airspaces.ts';
import { AIRSPACES_URL, loadConfig } from '../src/config.ts';
import { distance, parseLimit, parseOpenAir } from '../src/openair.ts';
import { start, type Running } from '../src/server.ts';

const NM = 1852;
/** un petit fichier OpenAIR : un polygone (CTR), un cercle (zone réglementée), un arc (TMA), une FIR, une zone haute,
 *  une zone dont l'activation est passée */
const FILE = `* essai
AC D
AY CTR
AN CTR ESSAI
AL GND
AH 3000ft AMSL
DP 45:50:00 N 006:00:00 E
DP 45:50:00 N 006:10:00 E
DP 45:40:00 N 006:10:00 E
DP 45:40:00 N 006:00:00 E

AC UNC
AY R
AN R 99 CERCLE
AL 1000ft AGL
AH FL115
V X=45:55:00 N 006:30:00 E
DC 2

AC D
AY TMA
AN TMA ARC
AL 300 m SOL
AH UNL
V X=46:00:00 N 006:00:00 E
V D=-
DP 46:10:00 N 006:00:00 E
DA 10,0,270
DP 46:00:00 N 006:00:00 E

AC UNC
AY FIR
AN FIR TOUT
AL GND
AH UNL
DP 45:00:00 N 005:00:00 E
DP 47:00:00 N 005:00:00 E
DP 47:00:00 N 008:00:00 E

AC C
AY CTA
AN CTA HAUTE
AL FL245
AH FL660
DP 45:00:00 N 005:00:00 E
DP 47:00:00 N 005:00:00 E
DP 47:00:00 N 008:00:00 E

AC UNC
AY R
AN R PASSEE
AA 2020-01-01T00:00:00Z/2020-01-02T00:00:00Z
AL GND
AH FL65
DP 45:50:00 N 006:00:00 E
DP 45:50:00 N 006:10:00 E
DP 45:40:00 N 006:10:00 E
`;

test('OpenAIR : polygone, cercle, arc, limites', () => {
  const z = parseOpenAir(FILE);
  assert.equal(z.length, 6);
  const [ctr, r, tma] = z;
  // le polygone, refermé
  assert.equal(ctr.name, 'CTR ESSAI'); assert.equal(ctr.cls, 'D'); assert.equal(ctr.type, 'CTR');
  assert.equal(ctr.ring.length, 5);
  assert.deepEqual(ctr.ring[0], ctr.ring[4]);
  assert.deepEqual(ctr.ring[1], [6 + 10 / 60, 45 + 50 / 60]);
  assert.deepEqual(ctr.bbox.map(v => +v.toFixed(4)), [6, 45.6667, 6.1667, 45.8333]);
  // le cercle : 2 NM autour de son centre, un point tous les 5°
  const c: [number, number] = [6.5, 45 + 55 / 60];
  assert.ok(r.ring.length >= 72);
  for (const p of r.ring) assert.ok(Math.abs(distance(c, p) - 2 * NM) < 1, String(distance(c, p)));
  // l'arc : 10 NM, de 0° à 270° dans le sens inverse des aiguilles (V D=-), donc par le nord-ouest
  const center: [number, number] = [6, 46], arc = tma.ring.slice(1, -2);
  for (const p of arc) assert.ok(Math.abs(distance(center, p) - 10 * NM) < 1);
  assert.ok(arc.every(p => p[0] <= 6.0001), 'l’arc passe à l’ouest du centre');
  assert.ok(Math.abs(arc[0][1] - (46 + 10 / 60)) < 0.01 && Math.abs(arc[0][0] - 6) < 1e-6, 'commence au nord');
  // limites
  assert.deepEqual(ctr.lower, { text: 'GND', m: 0, ref: 'GND' });
  assert.deepEqual(ctr.upper, { text: '3000 ft AMSL', m: 914, ref: 'MSL' });
  assert.deepEqual(r.lower, { text: '1000 ft AGL', m: 305, ref: 'AGL' });
  assert.deepEqual(r.upper, { text: 'FL115', m: 3505, ref: 'STD' });
  assert.deepEqual(tma.lower, { text: '300 m AGL', m: 300, ref: 'AGL' });
  assert.deepEqual(tma.upper, { text: 'UNL', m: null, ref: 'UNL' });
  assert.deepEqual(parseLimit('1 500 ft MSL'), { text: '1500 ft AMSL', m: 457, ref: 'MSL' });
  assert.deepEqual(parseLimit('SFC'), { text: 'GND', m: 0, ref: 'GND' });
  // illisible : le texte tel quel, sans hauteur inventée
  assert.deepEqual(parseLimit('voir NOTAM'), { text: 'voir NOTAM', m: null, ref: null });
  assert.deepEqual(z[5].act, [[1577836800, 1577923200]]);
});

test('OpenAIR : ce qui est montré et sa couleur', () => {
  const z = readyZones(FILE);
  // ni la FIR ni la zone au-dessus du FL195
  assert.deepEqual(z.map(x => x.props.name), ['CTR ESSAI', 'R 99 CERCLE', 'TMA ARC', 'R PASSEE']);
  assert.deepEqual(z.map(x => x.props.kind), ['c', 'r', 'c', 'r']);
  assert.equal(kindOf({ cls: 'G', type: 'RMZ' }), 'o');
  assert.equal(kindOf({ cls: 'R', type: '' }), 'r');
  // coordonnées à 5 décimales
  assert.ok(z[1].ring.every(([lo, la]) => Math.abs(lo * 1e5 - Math.round(lo * 1e5)) < 1e-6 && Math.abs(la * 1e5 - Math.round(la * 1e5)) < 1e-6));
});

test('pays d’une vue : ceux qui la touchent, aucun pour une vue trop large', () => {
  // Annecy et Chamonix : France, Suisse, Italie (le Mont-Blanc)
  assert.deepEqual(countriesFor([6, 45, 7, 46]), ['CH', 'FR', 'IT']);
  // le milieu de la France
  assert.deepEqual(countriesFor([2, 46, 3, 47]), ['FR']);
  // Pokhara (avec ses voisins : les boîtes sont grossières)
  assert.ok(countriesFor([83, 28, 84, 29]).includes('NP'));
  // Bir Billing : l'Inde, et la Chine de l'autre côté de la montagne
  assert.ok(countriesFor([76, 32, 77, 33]).includes('IN'));
  // l'océan
  assert.deepEqual(countriesFor([-40, 30, -39, 31]), []);
  // trop large, ou à l'envers
  assert.deepEqual(countriesFor([0, 40, 10, 50]), []);
  assert.deepEqual(countriesFor([7, 45, 6, 46]), []);
});

test('espaces aériens : lus une fois, gardés, redemandés une fois par jour après 05:00 UTC', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opn-asp-'));
  try {
    let t = Date.UTC(2026, 11, 9, 12);
    const calls: string[] = [];
    const get = (async (u: string, o?: RequestInit) => {
      const ims = new Headers(o?.headers).get('if-modified-since');
      calls.push(u.split('/').pop() + (ims ? ' ims' : ''));
      if (!u.endsWith('/fr_asp_v2.txt')) return new Response('', { status: 404 });
      if (ims) return new Response(null, { status: 304 });
      return new Response(FILE, { headers: { 'Last-Modified': 'Wed, 09 Dec 2026 01:46:25 GMT' } });
    }) as typeof fetch;
    const a = new Airspaces(dir, 'https://exemple.org/x/', get, () => t);
    const fc = JSON.parse((await a.geojson([6, 45, 7, 46]))!.json);
    assert.deepEqual(calls.sort(), ['ch_asp_v2.txt', 'fr_asp_v2.txt', 'it_asp_v2.txt']);
    // la zone dont l'activation est passée n'est pas montrée
    assert.deepEqual(fc.features.map((f: any) => f.properties.name), ['CTR ESSAI', 'R 99 CERCLE', 'TMA ARC']);
    assert.match(fc.features[0].properties.k, /^[\w-]{10}$/);
    // d'où vient chaque pays de la vue ; un pays qu'openAIP ne publie pas n'est pas un pays manquant
    assert.deepEqual(fc.countries.map((c: any) => [c.iso, c.state]), [['CH', 'none'], ['FR', 'ok'], ['IT', 'none']]);
    assert.equal(fc.countries[1].checked, t / 1000);
    assert.deepEqual(fc.zsm, { source: 'openaip', at: 0 });
    assert.deepEqual(fc.features[0].properties, { k: fc.features[0].properties.k, name: 'CTR ESSAI', cls: 'D', type: 'CTR', kind: 'c', lower: 'GND', lowerM: 0, lowerRef: 'GND', upper: '3000 ft AMSL', upperM: 914, upperRef: 'MSL', act: '', notam: false });
    // hors de la vue : rien
    assert.equal(JSON.parse((await a.geojson([2, 46, 3, 47]))!.json).features.length, 0);
    // trop large
    assert.equal(await a.geojson([0, 40, 10, 50]), null);
    // jusqu'à la relecture du lendemain, 05:00 UTC : rien de redemandé ; après, avec If-Modified-Since
    calls.length = 0;
    t += 16 * 3600e3; await a.geojson([6, 45, 7, 46]);
    assert.equal(calls.join(), '');
    t += 2 * 3600e3; await a.geojson([6, 45, 7, 46]);
    await new Promise(ok => setTimeout(ok, 20));
    assert.ok(calls.includes('fr_asp_v2.txt ims'), calls.join());
    // un autre serveur (redémarrage) lit le fichier gardé sans rien demander
    calls.length = 0;
    const b = new Airspaces(dir, 'https://exemple.org/x/', get, () => t);
    assert.equal(JSON.parse((await b.geojson([6, 45, 7, 46]))!.json).features.length, 3);
    assert.equal(calls.join(), '');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('un pays pas chargé est dit, pas gardé par le navigateur, et redemandé ; la copie d’avant sert et le dit', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opn-asp-'));
  try {
    let t = Date.UTC(2026, 11, 9, 12), down = true;
    const get = (async (u: string) => { if (down) throw new Error('coupé'); return u.endsWith('/fr_asp_v2.txt') ? new Response(FILE) : new Response('', { status: 404 }); }) as typeof fetch;
    const a = new Airspaces(dir, 'https://exemple.org/x/', get, () => t);
    const states = async () => { const r = (await a.geojson([2, 46, 3, 47]))!; return [JSON.parse(r.json).countries.map((c: any) => c.state).join(), r.complete]; };
    assert.deepEqual(await states(), ['failed', false]);
    t += 11 * 60e3; down = false;
    assert.deepEqual(await states(), ['ok', true]);
    // le lendemain, openAIP en panne
    t += 24 * 3600e3; down = true;
    await states(); await new Promise(ok => setTimeout(ok, 20));
    assert.deepEqual(await states(), ['old', true]);
    // personne n'a regardé ce pays depuis cinq jours : la copie d'avant n'est pas montrée sans avoir redemandé
    t += 5 * 24 * 3600e3; down = false;
    assert.deepEqual(await states(), ['ok', true]);
    assert.equal(JSON.parse((await a.geojson([2, 46, 3, 47]))!.json).countries[0].checked, t / 1000);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('ZSM : celles de SpotAiR à la place de celles d’openAIP, qui servent quand SpotAiR manque', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opn-asp-'));
  try {
    const zone = (ac: string, ay: string, name: string) => `AC ${ac}\nAY ${ay}\nAN ${name}\nAH 7201FT AMSL\nAL SFC\nDP 45:50:00 N 006:00:00 E\nDP 45:50:00 N 006:10:00 E\nDP 45:40:00 N 006:10:00 E\n\n`;
    const get = (async (u: string) => (u.endsWith('/fr_asp_v2.txt') ? new Response(zone('UNC', 'OFR', 'ZSM FIGEE (12)') + zone('UNC', 'R', 'R 1')) : new Response('', { status: 404 }))) as typeof fetch;
    const a = new Airspaces(dir, 'https://exemple.org/x/', get);
    const read = async () => { const j = JSON.parse((await a.geojson([6, 45, 7, 46]))!.json); return [j.zsm.source, j.features.map((f: any) => f.properties.name + ':' + f.properties.type).join()]; };
    assert.deepEqual(await read(), ['openaip', 'ZSM FIGEE (12):OFR,R 1:R']);
    a.zsm = async () => ({ text: zone('ZSM', 'PROTECT', 'ZSM Gypaète du jour'), at: 1e12 });
    assert.deepEqual(await read(), ['spotair', 'R 1:R,ZSM Gypaète du jour:PARK']);
    a.zsm = async () => { throw new Error('panne'); };
    assert.equal((await read())[0], 'openaip');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

let run: Running, base: string;
before(async () => {
  run = await start(loadConfig({ PORT: '0', HOST: '127.0.0.1', DATA_DIR: join(tmpdir(), 'opn-asp-server'), APP_KEYS: 'wsnav:cle-de-test-wsnav' }), ':memory:');
  base = `http://127.0.0.1:${run.port}`;
  const get = (async (u: string) => (u.endsWith('/fr_asp_v2.txt') ? new Response(FILE) : new Response('', { status: 404 }))) as typeof fetch;
  run.api.airspaces = new Airspaces(mkdtempSync(join(tmpdir(), 'opn-asp-')), 'https://exemple.org/x/', get);
});
after(() => run.close());

test('GET /api/v1/airspaces : sans clé, en gzip, bbox exigée ; AIRSPACES_URL', async () => {
  assert.equal(loadConfig({}).airspacesUrl, AIRSPACES_URL);
  assert.equal(loadConfig({ AIRSPACES_URL: 'off' }).airspacesUrl, '');
  assert.equal((await (await fetch(base + '/api/v1')).json()).airspaces, true);
  const r = await fetch(base + '/api/v1/airspaces?bbox=6,45,7,46', { headers: { 'Accept-Encoding': 'gzip' } });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('cache-control') ?? '', /max-age=600/);
  const fc = await r.json();
  assert.equal(fc.type, 'FeatureCollection');
  assert.equal(fc.features.length, 3);
  // la réponse compressée, lue à la main (fetch la décompresse sans le dire)
  const raw = await new Promise<Buffer>((ok, ko) => {
    import('node:http').then(({ get }) => get(base + '/api/v1/airspaces?bbox=6,45,7,46', { headers: { 'Accept-Encoding': 'gzip' } }, res => {
      const b: Buffer[] = [];
      assert.equal(res.headers['content-encoding'], 'gzip');
      res.on('data', c => b.push(c)).on('end', () => ok(Buffer.concat(b))).on('error', ko);
    }));
  });
  assert.equal(JSON.parse(gunzipSync(raw).toString()).features.length, 3);
  for (const q of ['', '?bbox=0,40,10,50', '?bbox=a,b,c,d', '?bbox=7,45,6,46']) assert.equal((await fetch(base + '/api/v1/airspaces' + q)).status, 400, q);
});
