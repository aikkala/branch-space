// Run with: npm test — which lines Code Space draws (web/src/lineFilter.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LINE_FILTERS, keepLine, inTests, onlyTestsUse, hiddenTestFiles, testPartIds, testedByNote, savedLineFilter, saveLineFilter, shownLineFilter } from '../web/src/lineFilter.js';

const byId = new Map([
  ['src/a.py', { id: 'src/a.py', kind: 'file', role: 'code' }],
  ['src/a.py#f', { id: 'src/a.py#f', kind: 'function' }],
  ['tests/test_a.py', { id: 'tests/test_a.py', kind: 'file', role: 'test' }],
  ['tests/test_a.py#test_f', { id: 'tests/test_a.py#test_f', kind: 'function' }],
  ['core', { id: 'core', kind: 'subsystem' }],
]);

test('every filter leaves out what it says', () => {
  assert.deepEqual(LINE_FILTERS.map((f) => f.id), ['all', 'no-tests', 'pointed']);
  const toTest = ['tests/test_a.py#test_f', 'src/a.py#f'];
  assert.equal(keepLine('all', ...toTest, { byId }), true);
  assert.equal(keepLine('no-tests', ...toTest, { byId }), false);
  assert.equal(keepLine('no-tests', 'tests/test_a.py', 'src/a.py', { byId }), false, 'file lines too');
  assert.equal(keepLine('no-tests', 'src/a.py#f', 'src/a.py#g', { byId }), true);
  assert.equal(keepLine('no-tests', 'core', 'other', { byId }), true, 'lines between parts stay');
  assert.equal(keepLine('pointed', 'src/a.py#f', 'src/a.py#g', { byId }), false);
});

test('what is pointed at keeps its lines, but not its lines to tests under no lines to tests', () => {
  const toTest = ['tests/test_a.py#test_f', 'src/a.py#f'];
  const focus = 'src/a.py#f';
  assert.equal(keepLine('all', ...toTest, { on: true, focus, byId }), true);
  assert.equal(keepLine('pointed', ...toTest, { on: true, focus, byId }), true);
  assert.equal(keepLine('no-tests', ...toTest, { on: true, focus, byId }), false, 'its test line is left out');
  assert.equal(keepLine('no-tests', 'tests/test_a.py', 'src/a.py', { on: true, focus: 'src/a.py', byId }), false, 'file lines too');
  assert.equal(keepLine('no-tests', 'src/a.py#g', 'src/a.py#f', { on: true, focus, byId }), true, 'its other lines stay');
  assert.equal(keepLine('pointed', 'src/a.py#g', 'src/a.py#f', { on: true, focus, byId }), true);
});

test('a test pointed at still shows what it tests under no lines to tests', () => {
  const toTest = ['tests/test_a.py#test_f', 'src/a.py#f'];
  assert.equal(keepLine('no-tests', ...toTest, { on: true, focus: 'tests/test_a.py#test_f', byId }), true);
  assert.equal(keepLine('no-tests', 'tests/test_a.py', 'src/a.py', { on: true, focus: 'tests/test_a.py', byId }), true);
  assert.equal(keepLine('no-tests', ...toTest, { on: false, focus: 'tests/test_a.py#test_f', byId }), false, 'only its own lines');
});

test('counts the test files whose lines are left out, each once', () => {
  const ids = new Map(byId);
  ids.set('tests/test_b.py', { id: 'tests/test_b.py', kind: 'file', role: 'test' });
  const links = { uses: ['src/a.py#g'], usedBy: ['tests/test_a.py#test_f', 'tests/test_a.py#test_g', 'tests/test_b.py#test_h', 'src/b.py#k'] };
  assert.deepEqual(hiddenTestFiles('no-tests', 'src/a.py#f', links, ids), ['tests/test_a.py', 'tests/test_b.py']);
  assert.deepEqual(hiddenTestFiles('all', 'src/a.py#f', links, ids), []);
  assert.deepEqual(hiddenTestFiles('pointed', 'src/a.py#f', links, ids), []);
  assert.deepEqual(hiddenTestFiles('no-tests', 'tests/test_a.py#test_f', links, ids), [], 'nothing left out of a test');
  assert.deepEqual(hiddenTestFiles('no-tests', 'src/a.py', { uses: [], usedBy: ['tests/test_b.py'] }, ids), ['tests/test_b.py']);
  assert.deepEqual(hiddenTestFiles('no-tests', 'src/a.py#f', { uses: ['src/a.py#g'], usedBy: [] }, ids), []);
  assert.deepEqual(hiddenTestFiles('no-tests', null, links, ids), []);
});

test('the note says how many test files', () => {
  assert.equal(testedByNote(0), null);
  assert.equal(testedByNote(1), 'tested by 1 file');
  assert.equal(testedByNote(2), 'tested by 2 files');
});

test('the hint for no lines to tests says what is pointed at leaves them out too', () => {
  const title = LINE_FILTERS.find((f) => f.id === 'no-tests').title;
  assert.doesNotMatch(title, /still shows all of its lines/);
  assert.match(title, /also for what you point at/);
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

test('under no lines to tests, the line to a group holding only tests goes too', () => {
  const nodes = [
    { id: 'folder:tests', kind: 'subsystem' }, { id: 'subsystem:core', kind: 'subsystem' }, { id: 'subsystem:mix', kind: 'subsystem' },
    { id: 'tests/a.py', kind: 'file', parent: 'folder:tests', role: 'test' },
    { id: 'src/a.py', kind: 'file', parent: 'subsystem:core', role: 'code' },
    { id: 'src/b.py', kind: 'file', parent: 'subsystem:mix', role: 'code' },
    { id: 'src/b_test.py', kind: 'file', parent: 'subsystem:mix', role: 'test' },
  ];
  const testParts = testPartIds(nodes);
  assert.deepEqual([...testParts], ['folder:tests']);
  const ids = new Map(nodes.map((n) => [n.id, n]));
  assert.equal(keepLine('no-tests', 'subsystem:core', 'folder:tests', { byId: ids, testParts }), false);
  assert.equal(keepLine('no-tests', 'folder:tests', 'subsystem:core', { byId: ids, testParts }), false);
  assert.equal(keepLine('no-tests', 'subsystem:core', 'subsystem:mix', { byId: ids, testParts }), true);
  assert.equal(keepLine('all', 'subsystem:core', 'folder:tests', { byId: ids, testParts }), true);
  assert.equal(keepLine('no-tests', 'subsystem:core', 'folder:tests', { on: true, focus: 'folder:tests', byId: ids, testParts }), true, 'pointing at the tests group shows its lines');
});
