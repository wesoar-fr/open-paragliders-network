import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NotamMap, drawnFor, gridPoints, linkActivations, nmsToZones, notamSchedule, notamShape, type LinkZone, type NotamSource } from '../src/notams.ts';
import { distance } from '../src/openair.ts';

const NOW = Date.UTC(2026, 11, 30, 12), D = (h: number) => new Date(NOW + h * 3600e3).toISOString().replace(/\.\d+Z$/, 'Z');
let id = 0;
const notam = (code: string, e: string, o: { q?: string; d?: string; from?: number; to?: number; fg?: string } = {}) => ({
  properties: { coreNOTAMData: {
    notam: { id: 'SIA' + ++id, number: `R${String(id).padStart(4, '0')}/26`, selectionCode: code, minimumFl: '000', maximumFl: '065', effectiveStart: D(o.from ?? -2), effectiveEnd: D(o.to ?? 5), text: '', affectedFir: 'LFMM' },
    notamTranslation: [{ type: 'ICAO', formattedText: `R${String(id).padStart(4, '0')}/26 NOTAMN\nQ) LFMM/${code}/V/BO/W/000/065/${o.q ?? '4530N00630E005'}\nA) LFMM B) 2612301000 C) 2612301700\n${o.d ? `D) ${o.d}\n` : ''}E) ${e}\n${o.fg ?? 'F) SFC G) 6500FT AMSL'}` }],
  } },
});
const SQUARE = 'ZRT ESSAI 454000N 0062000E - 454000N 0064000E - 452000N 0064000E - 452000N 0062000E - 454000N 0062000E';
const zone = (o: Partial<LinkZone>): LinkZone => ({ k: o.name ?? 'k', name: '', type: 'R', notam: false, act: [], bbox: [6.3, 45.3, 6.7, 45.7], ...o });
const view = async (items: unknown[] | null, zones: LinkZone[] = [], at = NOW) => {
  const src: NotamSource = async () => (items ? { items, at } : null);
  const a = (await new NotamMap(src, async () => zones, () => NOW).view([6.1, 45.1, 6.9, 45.9], 'ip'))!;
  return { a, j: JSON.parse(a.json) };
};

test('NOTAM : une zone temporaire lue dans le texte, polygone puis cercle, avec ses limites', () => {
  const { zones: [z, c], texts, bad } = nmsToZones([notam('QRTCA', SQUARE), notam('QWPLW', 'PARACHUTAGE RAYON 2 NM : 2NM RADIUS CENTRED ON 453000N 0063000E')], NOW);
  assert.equal(z.type, 'R'); assert.equal(z.circle, false);
  assert.deepEqual(z.bbox.map(v => +v.toFixed(2)), [6.33, 45.33, 6.67, 45.67]);
  assert.deepEqual([z.lower.ref, z.upper.m], ['GND', 1981]);
  assert.equal(c.type, 'Q');
  for (const p of c.ring) assert.ok(Math.abs(distance([6.5, 45.5], p) - 2 * 1852) < 5);
  assert.deepEqual([texts.length, bad], [0, 0]);
});

test('NOTAM : finis, trop hauts ou d’un autre sujet laissés ; un grand cercle Q) devient un texte, jamais perdu', () => {
  const r = nmsToZones([notam('QRTCA', SQUARE, { to: -1 }), notam('QRTCA', SQUARE, { fg: 'F) FL200 G) FL300' }), notam('QMRLC', 'PISTE FERMEE'),
    notam('QRTTT', 'TRIGGER NOTAM - AIP SUP 210/26', { q: '4530N00630E080' }), notam('QWELW', 'EXERCICE', { q: '4530N00630E005' })], NOW);
  assert.deepEqual(r.zones.map(z => [z.code, z.circle]), [['QWELW', true]]);
  assert.equal(r.texts.length, 1);
  assert.match(r.texts[0].text, /AIP SUP 210/);
  assert.equal(r.texts[0].at?.nm, 80);
});

test('NOTAM : horaires de l’item D), et une forme avec un arc', () => {
  const d0 = Date.UTC(2026, 11, 30), H = 3600e3;
  assert.deepEqual(notamSchedule('30 31 0800-1000', d0, d0 + 48 * H, 45, 6), [[d0 + 8 * H, d0 + 10 * H], [d0 + 32 * H, d0 + 34 * H]]);
  assert.equal(notamSchedule('SELON ACTIVITE', d0, d0 + 48 * H, 45, 6), undefined);
  const s = notamShape('E) 454000N 0063000E THEN CLOCKWISE ARC RADIUS 10NM CENTRED ON 453000N 0063000E TO 452000N 0063000E - 454000N 0063000E');
  assert.equal(s?.from, 'text');
  assert.ok(Math.max(...s!.polys[0].map(p => p[0])) > 6.7, 'l’arc passe par l’est');
});

test('zones « par NOTAM » : actives pendant leurs NOTAM, sinon rendues non confirmées, jamais retirées', () => {
  const { zones, texts } = nmsToZones([notam('QRRCA', 'ZONE LF-R196A1 ACT')], NOW);
  const z = [zone({ name: 'LF-R196A1 EST GAP (NOTAM)' }), zone({ name: 'LF-R60 BEAUCE (NOTAM MON-FRI)' }), zone({ name: 'LF-R3 TOUJOURS' }), zone({ name: 'TMA SION (NOTAM)', type: 'TMA' })];
  const { changes, dropped } = linkActivations(z, zones, texts, () => true);
  assert.deepEqual([...changes.keys()], ['LF-R196A1 EST GAP (NOTAM)', 'LF-R60 BEAUCE (NOTAM MON-FRI)']);
  assert.equal(changes.get(z[0].k)!.act.length, 1);
  assert.equal(changes.get(z[0].k)!.notams[0], zones[0].number);
  assert.deepEqual(changes.get(z[1].k), { act: [], watch: true, notams: [] });
  // le cercle du NOTAM : la vraie zone le remplace
  assert.equal(dropped.size, 1);
  // aucune réponse à cet endroit : rien n'est conclu
  assert.equal(linkActivations(z, [], [], () => false).changes.size, 0);
});

test('la vue : zones, textes sans tracé, et ce qui manque', async () => {
  assert.deepEqual(gridPoints([6.1, 45.1, 6.9, 45.9]), [[7, 45]]);
  assert.equal(gridPoints([0, 40, 10, 45]), null);
  const trigger = notam('QRTTT', 'TRIGGER NOTAM - AIP SUP 210/26', { q: '4530N00630E080' }), far = notam('QRTTT', 'TRIGGER', { q: '4000N00000E040' });
  const named = notam('QRRCA', 'LF-R196A1 ACT', { q: '4530N00630E080' });
  const { a, j } = await view([notam('QRTCA', SQUARE), trigger, far, named], [zone({ name: 'LF-R196A1 (NOTAM)' })]);
  assert.equal(a.complete, true);
  assert.equal(j.features.length, 1);
  assert.match(j.features[0].properties.nt, /ZRT ESSAI/);
  // le texte déjà attaché à sa zone et celui d'ailleurs ne sont pas comptés
  assert.equal(j.textCount, 1);
  assert.match(j.texts[0].text, /AIP SUP 210/);
  assert.deepEqual([j.missing, j.bad, j.source], [[], 0, 'SIA']);
  assert.equal(j.zones['LF-R196A1 (NOTAM)'].watch, true);

  // SOFIA muet : la case est dite manquante, rien n'est gardé, et les zones « par NOTAM » ne changent pas
  const m = await view(null, [zone({ name: 'LF-R196A1 (NOTAM)' })]);
  assert.equal(m.a.complete, false);
  assert.deepEqual([m.j.missing, m.j.cells, m.j.zones], [[[6, 44, 8, 46]], [], {}]);
});

test('NOTAM sans coordonnées dont la zone est déjà dessinée : la référence, le nom, ou l’endroit, les limites et le nombre', () => {
  const text = (e: string, fg = 'F) SFC G) 400FT AGL') => nmsToZones([notam('QRTTT', e, { from: -48, to: 480, fg })], NOW).texts[0];
  const S = NOW / 1000, gnd = { text: 'GND', m: 0, ref: 'GND' } as const, top = (ft: number) => ({ text: `${ft} ft AGL`, m: Math.round(ft * 0.3048), ref: 'AGL' as const });
  const act: [number, number][] = [[S - 1e5, S + 480 * 3600 - 7200]];
  const z = [
    zone({ name: 'ZRT COL DU LAUTARET', lower: gnd, upper: top(1300) }), zone({ name: 'ZRT BERGEROL A', lower: gnd, upper: top(2500), act }),
    zone({ name: 'ZRT BERGEROL B1', lower: gnd, upper: top(1000), act }), zone({ name: 'ZRT AUBENAS - VALS LES BAINS', lower: gnd, upper: top(400) }),
    zone({ name: 'LF-R71A SALON' }), zone({ name: 'LF-R71B SALON' }), zone({ name: 'LF-R71A COULOIR EST (VOL LIBRE)', type: 'GSEC' }),
  ];
  const on = (e: string, fg?: string, zs = z) => drawnFor(text('TRIGGER NOTAM - AIP SUP 115/26 : ' + e, fg), zs);
  assert.deepEqual(on("CREATION OF A TEMPORARY RESTRICTED AREA 'ZRT COL\nDU LAUTARET' FOR CNRS."), { on: ['ZRT COL DU LAUTARET'], part: false });
  assert.deepEqual(on("CREATION OF TWO TEMPORARY RESTRICTED AREAS (ZRT) CALLED 'BERGEROL'."), { on: ['ZRT BERGEROL A', 'ZRT BERGEROL B1'], part: false });
  assert.deepEqual(on("CREATION OF 3 TEMPORARY RESTRICTED AREAS 'ZRT BERGEROL'."), { on: ['ZRT BERGEROL A', 'ZRT BERGEROL B1'], part: true });
  assert.deepEqual(on('CREATION OF ONE ZRT FOR UNMANNED ACFT IN AUBENAS.'), { on: ['ZRT AUBENAS - VALS LES BAINS'], part: false });
  assert.deepEqual(on('RESTRICTED AREAS LF-R71 A B USE MODIFICATION'), { on: ['LF-R71A SALON', 'LF-R71B SALON'], part: false });
  assert.deepEqual(on('RESTRICTED AREAS LF-R71 A B C USE MODIFICATION'), { on: ['LF-R71A SALON', 'LF-R71B SALON'], part: true });
  // rien n'est affirmé : un autre nombre, un autre endroit, d'autres limites, aucun indice du nom ni de la fin
  const none = { on: [], part: false };
  assert.deepEqual(on('CREATION OF 16 TEMPORARY PROHIBITED AREAS FOR UNMANNED ACFT IN AUBENAS.'), none);
  assert.deepEqual(on('CREATION OF ONE ZRT IN AUBENAS.', undefined, [zone({ ...z[3], bbox: [7.5, 45.3, 7.7, 45.7] })]), none);
  assert.deepEqual(on('CREATION OF ONE ZRT IN AUBENAS.', 'F) SFC G) 500FT AGL'), none);
  assert.deepEqual(on('CREATION OF ONE ZRT IN THE ALPS.'), none);
});

test('la vue : un NOTAM sans coordonnées dit la zone qui est la sienne', async () => {
  const { j } = await view([notam('QRTTT', "TRIGGER NOTAM - AIP SUP 1/26 : CREATION OF A TEMPORARY AREA 'ZRT GARRIGUES'")], [zone({ name: 'ZRT GARRIGUES' })]);
  assert.deepEqual([j.textCount, j.texts[0].on, j.texts[0].part], [1, ['ZRT GARRIGUES'], false]);
});
