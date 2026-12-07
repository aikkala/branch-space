import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadShowPrLines, saveShowPrLines } from '../web/src/forkPrs.js';

test('PR lines are shown unless turned off, and the choice is kept', () => {
  const store = new Map();
  globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  assert.equal(loadShowPrLines(), true);
  saveShowPrLines(false);
  assert.equal(loadShowPrLines(), false);
  saveShowPrLines(true);
  assert.equal(loadShowPrLines(), true);
  delete globalThis.localStorage;
});

import { prLineKey, loadHiddenPrLines, saveHiddenPrLines, setPrLineHidden, visiblePrLinks } from '../web/src/forkPrs.js';

const memoryStore = () => {
  const store = new Map();
  globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
  return store;
};

test('a PR line is remembered by its PR number, or by its branch and base while it has none', () => {
  assert.equal(prLineKey({ branch: 'feature/a', base: 'main', number: 12 }), '#12');
  assert.equal(prLineKey({ branch: 'feature/a', base: 'main', number: null }), 'feature/a→main');
  assert.equal(prLineKey(null), null);
});

test('single PR lines can be hidden and shown again, per project, and are kept', () => {
  memoryStore();
  const a = { branch: 'feature/a', base: 'main', number: 12 };
  const b = { branch: 'feature/b', base: 'main', number: 13 };
  assert.deepEqual(loadHiddenPrLines('p1'), []);
  setPrLineHidden('p1', a, true);
  setPrLineHidden('p1', a, true); // twice: still once
  assert.deepEqual(loadHiddenPrLines('p1'), ['#12']);
  assert.deepEqual(loadHiddenPrLines('p2'), [], 'another project is not affected');
  setPrLineHidden('p1', b, true);
  assert.deepEqual(loadHiddenPrLines('p1'), ['#12', '#13']);
  setPrLineHidden('p1', '#12', false); // also by its key
  assert.deepEqual(loadHiddenPrLines('p1'), ['#13']);
  saveHiddenPrLines('p1', []);
  assert.deepEqual(loadHiddenPrLines('p1'), []);
  delete globalThis.localStorage;
});

test('a broken saved list counts as nothing hidden', () => {
  const store = memoryStore();
  store.set('branch-space:hidden-pr-lines:p1', '{not json');
  assert.deepEqual(loadHiddenPrLines('p1'), []);
  store.set('branch-space:hidden-pr-lines:p1', '{"a":1}');
  assert.deepEqual(loadHiddenPrLines('p1'), []);
  delete globalThis.localStorage;
});

test('hidden PR lines are left out of the picture, the others stay', () => {
  const links = [
    { branch: 'feature/a', base: 'main', number: 12 },
    { branch: 'feature/b', base: 'main', number: 13 },
    { branch: 'feature/c', base: 'dev', number: null },
  ];
  assert.equal(visiblePrLinks(links, []), links);
  assert.deepEqual(visiblePrLinks(links, ['#12']).map((l) => l.branch), ['feature/b', 'feature/c']);
  assert.deepEqual(visiblePrLinks(links, new Set(['feature/c→dev', '#13'])).map((l) => l.branch), ['feature/a']);
});
