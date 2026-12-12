// Run with: npm test — checks that branch lines keep their row in the picture from one redraw to the next.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layout, TIDY_ROWS } from '../web/src/layout.js';

const c = (sha, ...parents) => ({ sha, parents, time: 0, author: 'x', subject: sha });
const labelWidth = () => 40;
const lanesOf = (g) => Object.fromEntries(g.lines.filter((l) => l.name).map((l) => [l.name, l.lane]));
const draw = (commits, branches, extra = {}) => layout({ commits, branches, defaultBranch: 'main', labelWidth, ...extra });

// main: a-b-m1-m2-m3, and branches that all start from b, each with two steps of its own.
function fan(names, { mainTip = 'm3' } = {}) {
  const commits = [c('a'), c('b', 'a')];
  for (const n of names) commits.push(c(`${n}1`, 'b'), c(`${n}2`, `${n}1`));
  commits.push(c('m1', 'b'), c('m2', 'm1'), c('m3', 'm2'));
  const branches = [{ name: 'main', sha: mainTip }, ...names.map((n) => ({ name: n, sha: `${n}2` }))];
  return { commits, branches };
}
const without = ({ commits, branches }, gone) => ({
  commits: commits.filter((x) => !gone.some((n) => x.sha.startsWith(n))),
  branches: branches.filter((b) => !gone.includes(b.name)),
});

test('a branch keeps its row when another branch is removed', () => {
  const before = fan(['p', 'q', 'r']);
  const g1 = draw(before.commits, before.branches);
  assert.deepEqual(lanesOf(g1), { main: 0, p: 1, q: 2, r: 3 });

  const after = without(before, ['p']); // p was combined into one step and removed: its steps are gone
  const g2 = draw(after.commits, after.branches, { lanes: g1.lanes });
  assert.deepEqual(lanesOf(g2), { main: 0, q: 2, r: 3 }, 'q and r stay where they were');
  assert.deepEqual(g2.moved, []);
  assert.equal(g2.tidied, false);
  // Without the memory, the others would move in (which is what this guards against).
  assert.deepEqual(lanesOf(draw(after.commits, after.branches)), { main: 0, q: 1, r: 2 });
  // The removed branch is forgotten.
  assert.ok(!('b:p' in g2.lanes) && !('@p2' in g2.lanes));
});

test('a merged and removed branch leaves its steps on its row, and the others stay too', () => {
  const before = fan(['p', 'q', 'r']);
  const g1 = draw(before.commits, before.branches);
  // p merged into main with a merge step, then removed: its steps stay as an unnamed strand.
  const commits = [...before.commits, c('m4', 'm3', 'p2')];
  const branches = [{ name: 'main', sha: 'm4' }, ...before.branches.filter((b) => b.name !== 'main' && b.name !== 'p')];
  const g2 = draw(commits, branches, { lanes: g1.lanes });
  assert.deepEqual(lanesOf(g2), { main: 0, q: 2, r: 3 });
  const strand = g2.lines.find((l) => !l.name && l.headSha === 'p2');
  assert.equal(strand.lane, 1, "p's steps stay on p's row");
  assert.deepEqual(g2.moved, []);
});

test('a branch keeps its row when it grows, while there is still room', () => {
  const start = fan(['p', 'q', 'r']);
  const g1 = draw(start.commits, start.branches);
  const after = without(start, ['p']);
  const g2 = draw(after.commits, after.branches, { lanes: g1.lanes });
  // r gets another step, and q a much longer name next to its end-dot.
  const commits = [...after.commits, c('r3', 'r2')];
  const branches = after.branches.map((b) => (b.name === 'r' ? { ...b, sha: 'r3' } : b));
  const g3 = layout({ commits, branches, defaultBranch: 'main', labelWidth: (n) => (n === 'q' ? 400 : 40), lanes: g2.lanes });
  assert.deepEqual(lanesOf(g3), { main: 0, q: 2, r: 3 });
  assert.deepEqual(g3.moved, []);
});

// main: a b c d e f g h i (one line of steps); x starts at b with `xSteps` steps, y at g. With short names, y fits on
// x's row after x.
function twoInARow(xSteps) {
  const commits = [c('a'), c('b', 'a')];
  let prev = 'b';
  const xs = [];
  for (let i = 1; i <= xSteps; i++) {
    xs.push(c(`x${i}`, prev));
    prev = `x${i}`;
  }
  // x's steps come right after b, before the main line goes on (oldest first).
  commits.push(...xs, c('c', 'b'), c('d', 'c'), c('e', 'd'), c('f', 'e'), c('g', 'f'), c('y1', 'g'), c('h', 'g'), c('i', 'h'));
  const branches = [{ name: 'main', sha: 'i' }, { name: 'x', sha: `x${xSteps}` }, { name: 'y', sha: 'y1' }];
  return { commits, branches };
}

test('a branch moves only when another one really runs into it', () => {
  const s1 = twoInARow(1);
  const g1 = draw(s1.commits, s1.branches);
  assert.equal(lanesOf(g1).x, 1);
  assert.equal(lanesOf(g1).y, 1, 'y shares x’s row, after it');

  // x grows a little: still clear of y, nobody moves.
  const s2 = twoInARow(2);
  const g2 = draw(s2.commits, s2.branches, { lanes: g1.lanes });
  assert.deepEqual(lanesOf(g2), { main: 0, x: 1, y: 1 });
  assert.deepEqual(g2.moved, []);

  // x's name grows longer, still ending clear of y's start: nobody moves.
  const wide = (w) => (n) => (n === 'x' ? w : 40);
  const g3 = layout({ ...s2, defaultBranch: 'main', labelWidth: wide(80), lanes: g2.lanes });
  assert.deepEqual(lanesOf(g3), { main: 0, x: 1, y: 1 });
  assert.deepEqual(g3.moved, []);

  // Longer still, until it would sit on y's start: y has to move, x keeps its row.
  const g4 = layout({ ...s2, defaultBranch: 'main', labelWidth: wide(200), lanes: g3.lanes });
  assert.equal(lanesOf(g4).x, 1);
  assert.equal(lanesOf(g4).y, 2);
  assert.deepEqual(g4.moved, ['b:y']);
});

test("an open PR's dashed line claims room on the row as before, so a branch there moves out of its way", () => {
  const s = twoInARow(1);
  const g1 = draw(s.commits, s.branches);
  assert.equal(lanesOf(g1).y, 1);
  const g2 = draw(s.commits, s.branches, { lanes: g1.lanes, pullRequests: [{ branch: 'x', base: 'main' }] });
  assert.equal(lanesOf(g2).x, 1);
  assert.notEqual(lanesOf(g2).y, 1, 'y no longer sits on the dashed line’s path');
});

test("a new branch takes a free row and doesn't push out the ones already there", () => {
  const s = twoInARow(1);
  const g1 = draw(s.commits, s.branches);
  // n starts at a, before y, and reaches far enough to clash with y on row 1 once x is gone.
  const commits = [c('a'), c('n1', 'a'), ...s.commits.slice(1).filter((x) => x.sha !== 'x1'), c('n2', 'n1')];
  const branches = [...s.branches.filter((b) => b.name !== 'x'), { name: 'n', sha: 'n2' }];
  // A fresh packing would give n (the older start) row 1 and push y off it.
  assert.deepEqual(lanesOf(draw(commits, branches)), { main: 0, n: 1, y: 2 });
  const g2 = draw(commits, branches, { lanes: g1.lanes });
  assert.equal(lanesOf(g2).y, 1, 'y stays');
  assert.equal(lanesOf(g2).n, 2, 'the newcomer takes the nearest free row');
  assert.deepEqual(g2.moved, []);
});

test('the main line keeps row 0 whatever is remembered', () => {
  const s = fan(['p']);
  const g = draw(s.commits, s.branches, { lanes: { 'b:main': 3, 'b:p': 0 } });
  assert.deepEqual(lanesOf(g), { main: 0, p: 1 });
});

test('the picture is tidied only when rows are clearly wasted, and it does not flip back', () => {
  const all = fan(['p', 'q', 'r', 's', 't']);
  const g1 = draw(all.commits, all.branches);
  assert.deepEqual(lanesOf(g1), { main: 0, p: 1, q: 2, r: 3, s: 4, t: 5 });

  // One branch gone: one row to spare, which is left alone.
  const one = without(all, ['p']);
  const g2 = draw(one.commits, one.branches, { lanes: g1.lanes });
  assert.equal(g2.tidied, false);
  assert.deepEqual(lanesOf(g2), { main: 0, q: 2, r: 3, s: 4, t: 5 });

  // Two gone: the picture is TIDY_ROWS rows taller than it needs to be, so it is packed afresh.
  assert.equal(TIDY_ROWS, 2);
  const two = without(all, ['p', 'q']);
  const g3 = draw(two.commits, two.branches, { lanes: g2.lanes });
  assert.equal(g3.tidied, true);
  assert.deepEqual(lanesOf(g3), { main: 0, r: 1, s: 2, t: 3 });
  assert.deepEqual(g3.moved.sort(), ['b:r', 'b:s', 'b:t']);

  // Next redraw: the same rows, no tidy-up, nothing moves.
  const g4 = draw(two.commits, two.branches, { lanes: g3.lanes });
  assert.equal(g4.tidied, false);
  assert.deepEqual(lanesOf(g4), lanesOf(g3));
  assert.deepEqual(g4.moved, []);
});

test('rows remembered from an odd or broken memory are ignored safely', () => {
  const s = fan(['p', 'q']);
  for (const lanes of [null, {}, { 'b:p': 'two', 'b:q': -1 }, { 'b:p': 1.5 }]) {
    assert.deepEqual(lanesOf(draw(s.commits, s.branches, { lanes })), { main: 0, p: 1, q: 2 });
  }
});

test("the rows are kept per project in the browser's storage, and bad saved data is ignored", async () => {
  const { loadLanes, saveLanes } = await import('../web/src/laneMemory.js');
  const data = new Map();
  let writes = 0;
  const store = { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => { writes++; data.set(k, v); } };
  assert.equal(loadLanes('one', store), null, 'nothing saved yet');
  const saved = saveLanes('one', { 'b:x': 2, '@abc': 2 }, null, store);
  assert.deepEqual(loadLanes('one', store), { 'b:x': 2, '@abc': 2 });
  assert.equal(loadLanes('two', store), null, 'each project has its own');
  assert.equal(saveLanes('one', { 'b:x': 2, '@abc': 2 }, saved, store), saved);
  assert.equal(writes, 1, 'the same rows are not written again');
  data.set('branch-space:lanes:one', '{"b:x": "3", "b:y": 4, "b:z": 0}');
  assert.deepEqual(loadLanes('one', store), { 'b:y': 4 });
  data.set('branch-space:lanes:one', 'not json');
  assert.equal(loadLanes('one', store), null);
  // A storage that refuses (full, or turned off) doesn't break the picture.
  const refusing = { getItem: () => { throw new Error('no'); }, setItem: () => { throw new Error('no'); } };
  assert.equal(loadLanes('one', refusing), null);
  assert.doesNotThrow(() => saveLanes('one', { 'b:x': 1 }, null, refusing));
});
