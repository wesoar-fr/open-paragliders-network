import { test } from 'node:test';
import assert from 'node:assert/strict';
import { noticeOf, type NoticeState } from '../public/lib/airnotice.js';

const NOW = 1798636500;
const state = (air: Partial<NoticeState['air']> = {}, notam: Partial<NoticeState['notam']> = {}): NoticeState => ({
  now: NOW, view: [6, 45, 7, 46],
  air: { zoom: true, some: true, loading: false, error: false, isos: [{ iso: 'FR', state: 'ok', checked: NOW - 86400 }], zsm: { source: 'spotair', at: NOW }, ...air },
  notam: { off: false, zoom: true, loading: false, error: false, box: [4, 44, 8, 46], at: NOW - 600, missing: [], bad: 0, drawn: 3, unconfirmed: 0, texts: [], more: 0, ...notam },
});
const warns = (n: ReturnType<typeof noticeOf>) => [n.warn, n.air.filter(l => l.warn).length, n.notams.filter(l => l.warn).length];

test('pastille : tout est là', () => {
  assert.deepEqual(warns(noticeOf(state())), [false, 0, 0]);
});

test('pastille : rien ne manque en silence', () => {
  const cases: [string, NoticeState, number, number][] = [
    ['le serveur ne répond pas', state({ error: true, isos: null }), 1, 0],
    ['un pays pas chargé', state({ isos: [{ iso: 'FR', state: 'ok', checked: NOW }, { iso: 'IT', state: 'failed', checked: 0 }] }), 1, 0],
    ['rien de publié ici', state({ isos: [] }), 1, 0],
    ['NOTAM éteints sur ce serveur', state({}, { off: true }), 0, 1],
    ['NOTAM en échec', state({}, { error: true, at: 0 }), 0, 1],
    ['aucune case reçue', state({}, { at: 0, missing: [[6, 44, 8, 46]] }), 0, 1],
    ['une case manque', state({}, { missing: [[6, 44, 8, 46]] }), 0, 1],
    ['vue plus large que les cases', state({}, { box: [6, 44, 6.5, 46] }), 0, 1],
    ['réponse de plus de 6 h', state({}, { at: NOW - 7 * 3600 }), 0, 1],
    ['NOTAM illisible', state({}, { bad: 1 }), 0, 1],
  ];
  for (const [what, s, air, notams] of cases) assert.deepEqual(warns(noticeOf(s)), [true, air, notams], what);
  // des NOTAM sans tracé : la pastille en dit le nombre, sans orange, leur texte est dans le panneau
  const n = noticeOf(state({}, { texts: [{ name: 'R1', text: 'a', act: '' }], more: 1 }));
  assert.equal(n.warn, false);
  assert.match(n.text, /2/);
  assert.equal(n.bare.count, 2);
});

test('pastille : trop loin ou en route n’est pas une panne ; une case qui manque ailleurs non plus', () => {
  assert.deepEqual(warns(noticeOf(state({ zoom: false, isos: null }, { zoom: false, at: 0, box: null }))), [false, 0, 0]);
  assert.deepEqual(warns(noticeOf(state({}, { zoom: false, at: 0, box: null }))), [false, 0, 0]);
  const n = noticeOf(state({}, { loading: true, at: 0 }));
  assert.deepEqual([n.warn, n.busy], [false, true]);
  assert.deepEqual(warns(noticeOf(state({}, { missing: [[4, 44, 6, 46]] }))), [false, 0, 0]);
});

test('pastille : un NOTAM dont la zone est déjà dessinée n’est pas à lire ; en partie, si', () => {
  const t = (name: string, more = {}) => ({ name, text: 'a', act: '', ...more });
  const n = noticeOf(state({}, { texts: [t('R1', { on: ['ZRT A'], part: false }), t('R2', { on: ['ZRT B'], part: true }), t('R3')] }));
  assert.deepEqual([n.on.map(x => x.name), n.bare.count, n.warn], [['R1'], 2, false]);
  assert.match(n.text, /2/);
});
