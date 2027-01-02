import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { loadConfig } from '../src/config.ts';
import { start } from '../src/server.ts';
import { Wind } from '../src/wind.ts';

const INDEX = { v: 1, id: '2027010206-ab', run: '2027-01-02T06:00Z', la0: 41, lo0: -5.5, cell: 0.5, rows: 21, cols: 43, n: 51, unit: 0.5, levels: [10, 20], alts: [1000], altN: 21, days: [[1, 2], [3]] };

/** un faux serveur de vent : l'index, une case de 3 octets, rien colonne 1, calcul parti colonne 2 */
async function upstream() {
  const seen: { url: string; key: unknown }[] = [], state = { index: INDEX as unknown, down: false };
  const srv = createServer((req, res) => {
    seen.push({ url: req.url ?? '', key: req.headers['x-wsnav-key'] });
    const q = new URL(req.url ?? '', 'http://x').searchParams;
    if (state.down) { res.writeHead(503).end(); return; }
    if (!q.has('id')) { res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(state.index)); return; }
    if (q.get('c') === '1') { res.writeHead(204).end(); return; }
    if (q.get('c') === '2') { res.writeHead(404).end('{}'); return; }
    res.writeHead(200).end(Buffer.from([1, 2, 3]));
  });
  await new Promise<void>(ok => srv.listen(0, '127.0.0.1', ok));
  return { seen, state, url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}/wind.php?key=secret`, close: () => srv.close() };
}

test('vent prévu : la clé dans l’en-tête, l’index et les cases gardés, rien hors du calcul en cours', async () => {
  const up = await upstream();
  let now = 1e12;
  const w = new Wind(up.url, 'x', () => now);
  const [a, b] = await Promise.all([w.cell(INDEX.id, 0, 0, 0, 0), w.cell(INDEX.id, 0, 0, 0, 0)]);
  assert.deepEqual([...gunzipSync(a!)], [1, 2, 3]);
  assert.equal(a, b);
  assert.deepEqual([...gunzipSync((await w.cell(INDEX.id, 0, 0, 0, 0))!)], [1, 2, 3]);
  assert.equal(up.seen.length, 2, 'un index, une case');
  assert.ok(up.seen.every(s => s.key === 'secret' && !s.url.includes('secret')));
  assert.equal(await w.cell(INDEX.id, 1, 2, 20, 1), null);
  const bads: [string, number, number, number, number][] = [['autre', 0, 0, 0, 0], [INDEX.id, 2, 0, 0, 0], [INDEX.id, 0, 3, 0, 0], [INDEX.id, 0, 0, 21, 0], [INDEX.id, 0, 0, 0, 43]];
  for (const bad of bads) assert.equal(await w.cell(...bad), undefined);
  assert.equal(up.seen.length, 3, 'une case inconnue n’est pas demandée');
  // un calcul nouveau : les cases d'avant ne servent plus ; en panne, la copie de l'index sert, puis plus rien
  await assert.rejects(w.cell(INDEX.id, 0, 0, 0, 2));
  up.state.index = { ...INDEX, id: 'neuf' };
  assert.equal(JSON.parse(await w.index()).id, 'neuf');
  assert.equal(await w.cell(INDEX.id, 0, 0, 0, 0), undefined);
  up.state.down = true;
  now += 3600e3;
  assert.equal(JSON.parse(await w.index()).id, 'neuf');
  now += 3 * 3600e3;
  await assert.rejects(w.index());
  up.close();
});

test('GET /api/v1/wind : sans clé de logiciel, en gzip ; WIND_URL en https seulement, sans lui rien', async () => {
  assert.equal(loadConfig({}).windUrl, '');
  assert.equal(loadConfig({ WIND_URL: 'http://example.org/wind.php?key=a' }).windUrl, '');
  assert.equal(loadConfig({ WIND_URL: 'https://example.org/wind.php?key=a' }).windUrl, 'https://example.org/wind.php?key=a');
  const up = await upstream(), dir = mkdtempSync(join(tmpdir(), 'opn-wind-'));
  const cfg = loadConfig({ PORT: '0', HOST: '127.0.0.1', DATA_DIR: dir, APP_KEYS: 'x:cle-de-test-123', AIRSPACES_URL: 'off' });
  const run = await start({ ...cfg, windUrl: up.url }), at = `http://127.0.0.1:${run.port}/api/v1`;
  try {
    const info = await (await fetch(at)).text();
    assert.equal(JSON.parse(info).wind, true);
    assert.ok(!info.includes('secret'));
    assert.equal((await (await fetch(at + '/wind')).json() as typeof INDEX).id, INDEX.id);
    const r = await fetch(`${at}/wind/${INDEX.id}/0/0/0/0`);
    assert.equal(r.headers.get('content-encoding'), 'gzip');
    assert.deepEqual([...new Uint8Array(await r.arrayBuffer())], [1, 2, 3]);
    assert.equal((await fetch(`${at}/wind/${INDEX.id}/0/0/0/1`)).status, 204);
    assert.equal((await fetch(`${at}/wind/${INDEX.id}/0/0/99/0`)).status, 404);
    assert.equal((await fetch(`${at}/wind/n'importe/quoi`)).status, 404);
    up.state.down = true;
    assert.equal((await fetch(`${at}/wind/${INDEX.id}/0/0/3/3`)).status, 503);
  } finally { await run.close(); up.close(); rmSync(dir, { recursive: true, force: true }); }
});
