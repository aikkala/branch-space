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
