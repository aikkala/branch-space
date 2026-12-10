// Run with: npm test — which lines Code Space draws (web/src/lineFilter.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LINE_FILTERS, keepLine, inTests, onlyTestsUse, savedLineFilter, saveLineFilter, shownLineFilter } from '../web/src/lineFilter.js';

const byId = new Map([
  ['src/a.py', { id: 'src/a.py', kind: 'file', role: 'code' }],
  ['src/a.py#f', { id: 'src/a.py#f', kind: 'function' }],
  ['tests/test_a.py', { id: 'tests/test_a.py', kind: 'file', role: 'test' }],
  ['tests/test_a.py#test_f', { id: 'tests/test_a.py#test_f', kind: 'function' }],
  ['core', { id: 'core', kind: 'subsystem' }],
]);

test('every filter keeps the lines of what is pointed at; the others leave out what they say', () => {
  assert.deepEqual(LINE_FILTERS.map((f) => f.id), ['all', 'no-tests', 'pointed']);
  const toTest = ['tests/test_a.py#test_f', 'src/a.py#f'];
  assert.equal(keepLine('all', ...toTest, { byId }), true);
  assert.equal(keepLine('no-tests', ...toTest, { byId }), false);
  assert.equal(keepLine('no-tests', 'tests/test_a.py', 'src/a.py', { byId }), false, 'file lines too');
  assert.equal(keepLine('no-tests', 'src/a.py#f', 'src/a.py#g', { byId }), true);
  assert.equal(keepLine('no-tests', 'core', 'other', { byId }), true, 'lines between parts stay');
  assert.equal(keepLine('pointed', 'src/a.py#f', 'src/a.py#g', { byId }), false);
  for (const f of LINE_FILTERS) assert.equal(keepLine(f.id, ...toTest, { on: true, byId }), true, f.id);
});

test('tells what only tests use', () => {
  assert.equal(inTests('tests/test_a.py#test_f', byId), true);
  assert.equal(inTests('src/a.py#f', byId), false);
  assert.equal(onlyTestsUse(byId.get('src/a.py#f'), ['tests/test_a.py#test_f'], byId), true);
  assert.equal(onlyTestsUse(byId.get('src/a.py#f'), ['tests/test_a.py#test_f', 'src/a.py#g'], byId), false);
  assert.equal(onlyTestsUse(byId.get('src/a.py#f'), [], byId), false);
  assert.equal(onlyTestsUse(byId.get('tests/test_a.py#test_f'), ['tests/test_a.py#test_f'], byId), false);
});

test('the chosen filter is kept for next time', () => {
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  assert.equal(savedLineFilter(storage), 'all');
  saveLineFilter('pointed', storage);
  assert.equal(savedLineFilter(storage), 'pointed');
  store.set('branch-space.codespace.lines', 'nonsense');
  assert.equal(savedLineFilter(storage), 'all');
  assert.equal(savedLineFilter({ getItem: () => { throw new Error('blocked'); } }), 'all');
});

test('a review starts without lines to tests when the kept choice is all lines', () => {
  assert.equal(shownLineFilter('all', { comparing: true }), 'no-tests');
  assert.equal(shownLineFilter('pointed', { comparing: true }), 'pointed');
  assert.equal(shownLineFilter('no-tests', { comparing: true }), 'no-tests');
});

test('the whole-project view shows the kept choice', () => {
  for (const f of LINE_FILTERS) {
    assert.equal(shownLineFilter(f.id), f.id);
    assert.equal(shownLineFilter(f.id, { comparing: false, reviewPick: 'pointed' }), f.id);
  }
});

test('what the person picks during a review wins', () => {
  for (const f of LINE_FILTERS) assert.equal(shownLineFilter(f.id, { comparing: true, reviewPick: f.id }), f.id);
});
