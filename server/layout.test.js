// Run with: npm test — checks the graph layout used by the web UI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layout, DX, TIP } from '../web/src/layout.js';

const c = (sha, ...parents) => ({ sha, parents, time: 0, author: 'x', subject: sha });

test("each branch's end-dot sits a little past its last commit, never on top of a commit", () => {
  const commits = [c('a'), c('b', 'a'), c('f1', 'b'), c('f2', 'f1'), c('m3', 'b')];
  const branches = [
    { name: 'main', sha: 'm3' },
    { name: 'feature', sha: 'f2' },
    { name: 'fresh', sha: 'b' }, // no commits of its own yet
  ];
  const g = layout({ commits, branches, defaultBranch: 'main' });
  const byName = Object.fromEntries(g.lines.filter((l) => l.name).map((l) => [l.name, l]));

  for (const name of ['main', 'feature']) {
    const l = byName[name];
    assert.equal(l.tip.y, l.head.y, `${name}: end-dot stays on the branch's line`);
    assert.equal(l.tip.x, l.head.x + TIP * DX, `${name}: end-dot is past the last commit`);
    assert.deepEqual(l.points.at(-1), l.tip, `${name}: the line reaches the end-dot`);
  }
  assert.equal(byName.main.head, g.nodes.get('m3'));
  assert.equal(byName.feature.head, g.nodes.get('f2'));

  // No end-dot overlaps any commit.
  for (const l of Object.values(byName)) {
    for (const n of g.nodes.values()) {
      assert.ok(Math.hypot(n.x - l.tip.x, n.y - l.tip.y) > 16, `${l.name} end-dot clear of commit ${n.commit.sha}`);
    }
  }
  assert.ok(g.width >= byName.main.tip.x, 'fit includes the end-dots');
});

test('remote branches get their own line only for commits not here; otherwise a marker', () => {
  // main: a-b-m3 · feature: b-f1 · origin/main is behind at b · origin/feature has f2 on top of f1
  // origin/feature-x exists only on the remote · origin/same matches local `same` exactly.
  const commits = [c('a'), c('b', 'a'), c('f1', 'b'), c('m3', 'b'), c('f2', 'f1'), c('x1', 'a')];
  const branches = [
    { name: 'main', sha: 'm3' },
    { name: 'feature', sha: 'f1' },
    { name: 'same', sha: 'a' },
  ];
  const remoteBranches = [
    { name: 'origin/main', remote: 'origin', branch: 'main', sha: 'b' },
    { name: 'origin/feature', remote: 'origin', branch: 'feature', sha: 'f2' },
    { name: 'origin/feature-x', remote: 'origin', branch: 'feature-x', sha: 'x1' },
    { name: 'origin/same', remote: 'origin', branch: 'same', sha: 'a' },
  ];
  const g = layout({ commits, branches, remoteBranches, defaultBranch: 'main' });
  const byName = Object.fromEntries(g.lines.filter((l) => l.name).map((l) => [l.name, l]));

  // Local branches keep their commits; remote-only commits sit on dashed remote lines.
  assert.equal(g.nodes.get('f1').branch, 'feature');
  assert.equal(g.nodes.get('f2').branch, 'origin/feature');
  assert.equal(g.nodes.get('x1').branch, 'origin/feature-x');
  assert.ok(byName['origin/feature'].remote && byName['origin/feature-x'].remote);
  assert.ok(!byName.main.remote && !byName.feature.remote);
  assert.ok(g.nodes.get('f2').remote);

  // origin/main is behind: a marker on its commit, not a line. origin/same matches `same`: nothing extra.
  assert.equal(byName['origin/main'], undefined);
  assert.equal(byName['origin/same'], undefined);
  assert.deepEqual(g.remoteMarks.map((m) => [m.sha, m.names]), [['b', ['origin/main']]]);
  assert.equal(g.remoteMarks[0].node, g.nodes.get('b'));
});

test('without remote branches the layout is unchanged', () => {
  const commits = [c('a'), c('b', 'a')];
  const g = layout({ commits, branches: [{ name: 'main', sha: 'b' }], defaultBranch: 'main' });
  assert.deepEqual(g.remoteMarks, []);
  assert.equal(g.lines.length, 1);
});
