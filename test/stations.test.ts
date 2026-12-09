import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { merge, parseStations, Stations } from '../src/stations.ts';
import { loadConfig, WINDSMOBI_URL } from '../src/config.ts';

const NOW = 1_800_000_000;
const raw = (id: string, lat: number, lon: number, t: number, more: Record<string, unknown> = {}) =>
  ({ _id: id, short: id.toUpperCase(), alt: 1000, loc: { type: 'Point', coordinates: [lon, lat] }, 'pv-name': 'ffvl.fr', last: { _id: t, 'w-dir': 270, 'w-avg': 12, 'w-max': 20 }, ...more });

test('balises : format de winds.mobi, mesures de plus de 3 h, balises en panne et lignes mal formées laissées', () => {
  const list = parseStations([
    raw('a', 45.9, 6.1, NOW - 60),
    raw('vieille', 45.9, 6.2, NOW - 3 * 3600 - 1),
    raw('panne', 45.9, 6.3, NOW - 60, { status: 'red' }),
    { _id: 'sans-position', last: { _id: NOW } },
    raw('dwd', 47, 11, NOW - 60, { 'pv-name': 'dwd.de', alt: null }),
    'texte',
  ], NOW);
  assert.deepEqual(list.map(s => s.id), ['a', 'dwd']);
  assert.equal(list[0].p, 'FFVL');
  assert.equal(list[1].p, 'Quelle: Deutscher Wetterdienst', 'la mention de sa licence à côté de la donnée');
  assert.equal(list[1].alt, null);
  assert.deepEqual(parseStations({ error: 'x' }, NOW), []);
});

test('balises : une même balise de deux réseaux gardée une fois, la plus récente ; les plus proches d’abord', () => {
  const [a, b, c] = parseStations([
    raw('ffvl', 45.9, 6.1, NOW - 300),
    raw('owm', 45.9001, 6.1001, NOW - 60, { 'pv-name': 'openwindmap.org' }),
    raw('loin', 46.5, 6.1, NOW - 60),
  ], NOW).map(s => [s]);
  const out = merge([a, b, c], { lat: 46.4, lon: 6.1 });
  assert.deepEqual(out.map(s => s.id), ['loin', 'owm']);
  // même endroit, 200 m plus haut : deux balises
  const high = parseStations([raw('haut', 45.9001, 6.1001, NOW - 60, { alt: 1200 })], NOW);
  assert.equal(merge([a, high], { lat: 45.9, lon: 6.1 }).length, 2);
});

test('balises : aucune source sans réglage, winds.mobi seulement avec STATIONS_WINDSMOBI=1, serveur de balises en https', () => {
  const off = loadConfig({});
  assert.equal(off.stationsWindsmobi, '');
  assert.equal(off.stationsUrl, '');
  assert.equal(loadConfig({ STATIONS_WINDSMOBI: '1' }).stationsWindsmobi, WINDSMOBI_URL);
  assert.equal(loadConfig({ STATIONS_URL: 'https://example.org/stations.php?key=abc' }).stationsUrl, 'https://example.org/stations.php?key=abc');
  assert.equal(loadConfig({ STATIONS_URL: 'http://example.org/stations.php' }).stationsUrl, '');
  assert.equal(new Stations({ windsmobi: '', server: '', ua: 'x' }).on, false);
});

test('balises : les deux sources lues par le serveur, la clé dans l’en-tête, une réponse gardée pour un même endroit', async () => {
  const seen: { url: string; key: string | undefined; ua: string | undefined }[] = [];
  const t = Math.floor(Date.now() / 1000);
  const srv = createServer((req, res) => {
    seen.push({ url: req.url ?? '', key: req.headers['x-wsnav-key'] as string | undefined, ua: req.headers['user-agent'] });
    const body = req.url?.startsWith('/wm/') ? [raw('wm', 45.9, 6.1, t - 60)] : [raw('ws', 46.0, 6.3, t - 60, { 'pv-name': 'meteofrance.fr' })];
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  });
  await new Promise<void>(ok => srv.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  try {
    const st = new Stations({ windsmobi: base + '/wm/', server: base + '/stations.php?key=secret', ua: 'opn-test' });
    const a = JSON.parse(await st.near(45.91, 6.12, 70));
    assert.deepEqual(a.map((s: { id: string }) => s.id).sort(), ['wm', 'ws']);
    assert.equal(seen.length, 2);
    const ws = seen.find(s => s.url.startsWith('/stations.php'))!;
    assert.equal(ws.key, 'secret');
    assert.doesNotMatch(ws.url, /secret/, 'la clé ne passe pas dans l’adresse');
    assert.match(ws.url, /r=90/, 'rayon arrondi aux 30 km');
    assert.equal(seen[0].ua, 'opn-test');
    // un autre lecteur au même endroit : la réponse gardée
    await st.near(45.95, 6.05, 80);
    assert.equal(seen.length, 2);
  } finally { srv.close(); }
});
