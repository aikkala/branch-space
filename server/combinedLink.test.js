// Run with: npm test — the dotted line from a branch to the step it was combined into (web/src/layout.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layout, mergePath, orderForCombined, combinedLabel, combinedLinkTitle, combinedMarkTitle, DX, TIP } from '../web/src/layout.js';

const c = (sha, ...parents) => ({ sha, parents, time: 0, author: 'x', subject: sha });
const main = (sha) => ({ name: 'main', sha });
const record = (o = {}) => ({ commit: 's', branch: 'feature/dark', head: 'f2', steps: 2, into: 'main', ...o });

test('a line joins the branch to its combined step, and the words under the step get shorter', () => {
  const commits = [c('a'), c('f1', 'a'), c('f2', 'f1'), c('s', 'a')];
  const g = layout({ commits, branches: [main('s'), { name: 'feature/dark', sha: 'f2' }], defaultBranch: 'main', combined: [record()] });
  assert.equal(g.combinedLinks.length, 1);
  const [l] = g.combinedLinks;
  assert.equal(l.from, g.nodes.get('f2'));
  assert.equal(l.to, g.nodes.get('s'));
  assert.equal(l.carriesOn, false);
  assert.notEqual(l.from.y, l.to.y);
  assert.equal(g.combinedMarks.length, 1, 'the ring stays');
  assert.deepEqual(g.combinedMarks[0].names, ['2 commits squashed']);
  // It is drawn in the shape of a normal merge line, whatever the theme's shape.
  for (const shape of ['curve', 'trace', 'pipe']) {
    const d = mergePath(l.from, l.to, shape);
    assert.ok(d.startsWith(`M${l.from.x},${l.from.y}`) && d.endsWith(`${l.to.x},${l.to.y}`), d);
  }
  // It isn't a merge: nothing about the branches themselves changes.
  assert.deepEqual(g.merges, []);
});

test('work added after combining carries on past the line, which starts where the branch was then', () => {
  // `n1`, `n2` came after the combined step `s`; git may list them in any of these orders (no order is wrong to it).
  const orders = [
    ['a', 's', 'f1', 'f2', 'n1', 'n2'], // the branch is the newest: git lists the main line before it
    ['a', 'f1', 'f2', 'n1', 'n2', 's'], // the main line is the newest
  ];
  const all = { a: c('a'), f1: c('f1', 'a'), f2: c('f2', 'f1'), n1: c('n1', 'f2'), n2: c('n2', 'n1'), s: c('s', 'a') };
  for (const order of orders) {
    const g = layout({ commits: order.map((s) => all[s]), branches: [main('s'), { name: 'feature/dark', sha: 'n2' }], defaultBranch: 'main', combined: [record()] });
    const x = (sha) => g.nodes.get(sha).x;
    const [l] = g.combinedLinks;
    assert.equal(l.from, g.nodes.get('f2'), 'starts at the recorded step, not the newest');
    assert.equal(l.carriesOn, true);
    assert.match(combinedLinkTitle(l), /ring marks the last commit that went in/);
    assert.ok(x('f2') < x('s'), 'the line runs forwards');
    assert.ok(x('s') < x('n1') && x('n1') < x('n2'), 'the newer work is past the combined step');
    // So the line turns away right at the recorded step, rather than along the newer work.
    assert.ok(mergePath(l.from, l.to).startsWith(`M${l.from.x},${l.from.y} C`));
    assert.equal(g.lines.find((b) => b.name === 'feature/dark').tip.x, x('n2') + TIP * DX);
  }
});

test('no line, and the full words, when the step the branch was at is not drawn', () => {
  const full = ['feature/dark · 2 commits squashed'];
  // The branch was removed, its steps with it.
  const gone = layout({ commits: [c('a'), c('s', 'a')], branches: [main('s')], defaultBranch: 'main', combined: [record()] });
  assert.deepEqual(gone.combinedLinks, []);
  assert.deepEqual(gone.combinedMarks[0].names, full);

  // Folded away in older history: GitHub's copy of an old branch, long before the recent commits.
  const commits = [c('a'), c('f1', 'a'), c('f2', 'f1'), ...Array.from({ length: 12 }, (_, i) => c(`m${i}`, i ? `m${i - 1}` : 'a')), c('s', 'm11'), c('z', 's')];
  const old = { commits, branches: [main('z')], remoteBranches: [{ name: 'origin/feature/dark', remote: 'origin', branch: 'feature/dark', sha: 'f2' }], defaultBranch: 'main', combined: [record()] };
  const folded = layout({ ...old, recent: 5 });
  assert.ok(folded.from > 0 && !folded.nodes.has('f2') && folded.nodes.has('s'));
  assert.deepEqual(folded.combinedLinks, []);
  assert.deepEqual(folded.combinedMarks[0].names, full);
  // Showing more history brings the line back, also for a branch drawn only as GitHub's copy.
  const shown = layout(old);
  assert.equal(shown.combinedLinks.length, 1);
  assert.equal(shown.combinedLinks[0].from.branch, 'origin/feature/dark');
  assert.deepEqual(shown.combinedMarks[0].names, ['2 commits squashed']);

  // An older record that doesn't say where the branch was.
  assert.deepEqual(layout({ commits: [c('a'), c('s', 'a')], branches: [main('s')], defaultBranch: 'main', combined: [record({ head: undefined })] }).combinedLinks, []);
});

test('features combined into an autopilot round get their lines to the round', () => {
  const round = 'autopilot/2026-12-10';
  const commits = [c('a'), c('f1', 'a'), c('g1', 'a'), c('s1', 'a'), c('s2', 's1'), c('m', 'a', 's2')];
  const combined = [record({ commit: 's1', head: 'f1', branch: 'f', steps: 1, into: round }), record({ commit: 's2', head: 'g1', branch: 'g', steps: 1, into: round })];
  const g = layout({ commits, branches: [main('m'), { name: round, sha: 's2' }, { name: 'f', sha: 'f1' }, { name: 'g', sha: 'g1' }], defaultBranch: 'main', combined });
  assert.deepEqual(g.combinedLinks.map((l) => [l.from.branch, l.to.branch]), [['f', round], ['g', round]]);
  assert.equal(g.merges.length, 1, 'the round itself joins the main line with a normal merge');
  assert.ok(g.combinedLinks.every((l) => l.from.y !== l.to.y));
});

test("no other branch is put in the stretch of the branch's row its line runs along", () => {
  // `later` starts on the main line well after `feature/dark` ended, and before that was combined.
  const commits = [c('a'), c('f1', 'a'), c('f2', 'f1'), ...Array.from({ length: 12 }, (_, i) => c(`m${i}`, i ? `m${i - 1}` : 'a')), c('l', 'm7'), c('s', 'm11')];
  const branches = [main('s'), { name: 'feature/dark', sha: 'f2' }, { name: 'later', sha: 'l' }];
  const lane = (g, name) => g.lines.find((l) => l.name === name).lane;
  const apart = layout({ commits, branches, defaultBranch: 'main', labelWidth: () => 20 });
  assert.equal(lane(apart, 'later'), lane(apart, 'feature/dark'));
  const joined = layout({ commits, branches, defaultBranch: 'main', labelWidth: () => 20, combined: [record()] });
  assert.notEqual(lane(joined, 'later'), lane(joined, 'feature/dark'));
});

test('the words make sense for one commit and for an unknown number, and always name the branch on pointing', () => {
  assert.equal(combinedLabel({ branch: 'b', steps: 5, linked: true }), '5 commits squashed');
  assert.equal(combinedLabel({ branch: 'b', steps: 1, linked: true }), 'squashed');
  assert.equal(combinedLabel({ branch: 'b', linked: true }), 'squashed');
  assert.equal(combinedLabel({ branch: 'b', steps: 5 }), 'b · 5 commits squashed');
  assert.equal(combinedLabel({ branch: 'b' }), 'b');
  for (const title of [combinedMarkTitle, combinedLinkTitle]) {
    assert.match(title({ branch: 'feature/dark', steps: 5, into: 'autopilot/x' }), /feature\/dark .*squashed into autopilot\/x here as one commit.* 5 commits/);
    assert.match(title({ branch: 'feature/dark' }), /feature\/dark .*the main line here/);
    assert.doesNotMatch(title({ branch: 'feature/dark', steps: 1 }), /1 commit|null|\bsteps?\b/);
  }
});

test('ordering for combined steps keeps parents before children and never goes round in circles', () => {
  const commits = [c('a'), c('s', 'a'), c('f1', 'a'), c('m', 's'), c('f2', 'f1')];
  const order = orderForCombined(commits, [record()]).map((x) => x.sha);
  assert.deepEqual(order, ['a', 'f1', 'f2', 's', 'm']);
  // Nothing to do: the same list.
  assert.equal(orderForCombined(commits, []), commits);
  assert.equal(orderForCombined(commits, [record({ head: 'gone' })]), commits);
  // A record that contradicts the history (the branch holds the step it is said to have become) changes nothing.
  const odd = [c('a'), c('s', 'a'), c('f2', 's')];
  assert.deepEqual(orderForCombined(odd, [record()]).map((x) => x.sha), ['a', 's', 'f2']);
  // A branch built on the combined one, itself combined later.
  const stacked = [c('a'), c('f1', 'a'), c('g1', 'f1'), c('s', 'a'), c('t', 's')];
  const both = orderForCombined(stacked, [record({ head: 'f1' }), record({ commit: 't', head: 'g1' })]).map((x) => x.sha);
  assert.deepEqual(both, ['a', 'f1', 's', 'g1', 't']);
});
