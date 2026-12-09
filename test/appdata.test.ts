import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { loadConfig } from '../src/config.ts';
import { icaoTime, servedFor, sofiaCoord, sofiaItems, zsmClean } from '../src/appdata.ts';
import { start, type Running } from '../src/server.ts';

const NOTAM_KEY = 'cle-notam-de-test';
let run: Running, base: string, dir: string;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'opn-data-'));
  const packs = join(dir, 'packs');
  mkdirSync(join(packs, 'obstacles', 'ch'), { recursive: true });
  writeFileSync(join(packs, 'obstacles', 'index.json.gz'), gzipSync(JSON.stringify({ v: 1, date: '2026-12-08', cells: { '45_6': 'aa' }, world: false })));
  writeFileSync(join(packs, 'obstacles', '45_6.json.gz'), gzipSync('{"v":1,"date":"2026-12-08","o":[]}'));
  run = await start(loadConfig({ PORT: '0', HOST: '127.0.0.1', DATA_DIR: dir, PACKS_DIR: packs, NOTAM_KEYS: NOTAM_KEY }), ':memory:');
  base = `http://127.0.0.1:${run.port}`;
});
after(async () => { await run.close(); rmSync(dir, { recursive: true, force: true }); });

test('/data/ : un paquet tel quel en gzip, décompressé pour qui ne le prend pas, 304 sur son ETag ; rien hors des carrés', async () => {
  const r = await fetch(`${base}/data/obstacles/45_6.json`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('access-control-allow-origin'), '*');
  assert.equal(r.headers.get('cache-control'), 'public, max-age=604800');
  assert.deepEqual(await r.json(), { v: 1, date: '2026-12-08', o: [] });
  const etag = r.headers.get('etag')!;
  assert.equal((await fetch(`${base}/data/obstacles/45_6.json`, { headers: { 'If-None-Match': etag } })).status, 304);
  const i = await fetch(`${base}/data/obstacles/index.json`);
  assert.equal(i.headers.get('cache-control'), 'no-cache');
  assert.equal((await i.json()).world, false);
  for (const p of ['/data/obstacles/46_6.json', '/data/obstacles/../x.json', '/data/sites/ch/index.json', '/data/autre'])
    assert.equal((await fetch(base + p)).status, 404, p);
});

test('/data/notam : sans la clé (en-tête) refusé, position vérifiée', async () => {
  assert.equal((await fetch(`${base}/data/notam?locationLatitude=46&locationLongitude=6`)).status, 403);
  assert.equal((await fetch(`${base}/data/notam?locationLatitude=46&locationLongitude=6&key=${NOTAM_KEY}`)).status, 403);
  assert.equal((await fetch(`${base}/data/notam?locationLatitude=x&locationLongitude=6`, { headers: { 'X-WSNav-Key': NOTAM_KEY } })).status, 400);
  // pas de ZSM ni d'openAIP réglés : pas de route
  assert.equal((await fetch(`${base}/data/zsm`)).status, 404);
  assert.equal((await fetch(`${base}/data/airspace/fr_asp_v2.txt`)).status, 404);
});

test('SOFIA : coordonnées, heures, NOTAM au format NMS, une fois chacun, et les gros cercles cachés aux anciennes applis', () => {
  assert.equal(sofiaCoord(45.75, false), '4545N');
  assert.equal(sofiaCoord(-6.25, true), '00615W');
  assert.equal(sofiaCoord(5.9999, true), '00600E');
  assert.equal(icaoTime('2026-11-13T08:00:00Z'), '2611130800');
  assert.equal(icaoTime('PERM'), '');
  const n = (id: string, code45: string, radius: number) => ({
    pibSection: 'x', id, series: 'R', number: 1234, year: 26, type: 'N', startValidity: '2026-12-09T08:00:00Z', endValidity: '2026-12-09T17:00:00Z',
    qLine: { fir: 'LFMM', code23: 'RT', code45, traffic: 'V', purpose: 'BO', scope: 'W', lower: 0, upper: 115 },
    coordinates: '4545N00615E', radius, itemA: 'LFMM', itemE: 'ZONE R ACTIVE',
  });
  const json = JSON.stringify({ listnotams: { a: [n('1', 'CA', 5), n('2', 'TT', 5)], b: { c: [n('1', 'CA', 5), n('3', 'CA', 50), { pibSection: 'x', id: '4', qLine: { code23: 'MR', code45: 'LC' }, number: 1, startValidity: 'x' }] } } });
  const html = `<html><div id="Message">${json.replace(/"/g, '&quot;')}</div></html>`;
  const items = sofiaItems(html);
  assert.equal(items.length, 3);
  const first = (items[0] as any).properties.coreNOTAMData;
  assert.equal(first.notam.number, 'R1234/26');
  assert.equal(first.notam.selectionCode, 'QRTCA');
  assert.equal(first.notamTranslation[0].formattedText, 'R1234/26 NOTAMN\nQ) LFMM/QRTCA/V/BO/W/000/115/4545N00615E005\nA) LFMM B) 2612090800 C) 2612091700\nE) ZONE R ACTIVE');
  const body = JSON.stringify({ items, source: 'SIA' });
  assert.equal(JSON.parse(servedFor(body, false)).items.length, 1);
  assert.equal(JSON.parse(servedFor(body, true)).items.length, 3);
  assert.throws(() => sofiaItems('<html>erreur</html>', 500));
  assert.throws(() => sofiaItems('<div id="Message">{&quot;message&quot;:&quot;session&quot;}</div>'));
});

test('ZSM : zones inactives retirées, page d\'erreur et fichier coupé refusés', () => {
  const [text, n] = zsmClean('* ZSM SpotAiR\r\nAC R\r\nAN Nid 1\r\n* AUID x active=1\r\nDP 45:00:00 N 006:00:00 E\r\nAC R\r\nAN Nid 2\r\n* AUID y active=0\r\nDP 45:00:00 N 006:00:00 E\r\n');
  assert.equal(n, 1);
  assert.match(text, /Nid 1/);
  assert.doesNotMatch(text, /Nid 2/);
  assert.throws(() => zsmClean('<!DOCTYPE html><html></html>'));
  assert.throws(() => zsmClean('* ZSM\nAC R\nAN coupé\n'));
});
