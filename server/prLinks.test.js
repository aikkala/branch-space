// Run with: npm test — checks the dashed "proposed merge" lines drawn for open PRs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layout, prLinks, DX } from '../web/src/layout.js';

const c = (sha, ...parents) => ({ sha, parents, time: 0, author: 'x', subject: sha });
const commits = [c('a'), c('b', 'a'), c('f1', 'b'), c('f2', 'f1'), c('m3', 'b'), c('g1', 'b')];
const graph = layout({
  commits,
  branches: [{ name: 'main', sha: 'm3' }, { name: 'feature', sha: 'f2' }, { name: 'other', sha: 'g1' }],
  remoteBranches: [],
  defaultBranch: 'main',
});
const line = (name) => graph.lines.find((l) => l.name === name);

test('an open PR made here links its branch to the branch it goes into', () => {
  const links = prLinks({ lines: graph.lines, prs: { feature: { number: 12, base: 'main', state: 'open', title: 'Add x' } } });
  assert.equal(links.length, 1);
  const [l] = links;
  assert.equal(l.branch, 'feature');
  assert.equal(l.base, 'main');
  assert.equal(l.number, 12);
  assert.deepEqual(l.from, line('feature').tip);
  assert.equal(l.to.y, line('main').tip.y);
  assert.ok(l.to.x >= line('main').tip.x && l.to.x >= l.from.x + DX, 'ends at or past the end of the base branch, to the right');
  assert.match(l.d, /^M/);
});

test('accepted or closed PRs, and PRs whose branches are not drawn, get no line', () => {
  const prs = {
    feature: { number: 1, base: 'main', state: 'merged' },
    other: { number: 2, base: 'main', state: 'closed' },
    gone: { number: 3, base: 'main', state: 'open' },
  };
  assert.deepEqual(prLinks({ lines: graph.lines, prs }), []);
  assert.deepEqual(prLinks({ lines: graph.lines, prs: { feature: { number: 4, base: 'nowhere', state: 'open' } } }), []);
});

test("open PRs on GitHub show too, but a record here wins over GitHub's list", () => {
  const githubPrs = [
    { number: 7, branch: 'other', base: 'main', title: 'From GitHub' },
    { number: 8, branch: 'feature', base: 'main' },
    { number: 9, branch: 'other', base: 'main', fromFork: true },
  ];
  const links = prLinks({ lines: graph.lines, prs: { feature: { number: 8, base: 'main', state: 'merged' } }, githubPrs });
  assert.deepEqual(links.map((l) => [l.branch, l.number]), [['other', 7]]);
});

test("a branch only on the remote is found as origin/<name>", () => {
  const g = layout({
    commits: [c('a'), c('b', 'a'), c('r1', 'b')],
    branches: [{ name: 'main', sha: 'b' }],
    remoteBranches: [{ name: 'origin/remote-only', sha: 'r1', remote: 'origin', branch: 'remote-only' }],
    defaultBranch: 'main',
  });
  const links = prLinks({ lines: g.lines, githubPrs: [{ number: 5, branch: 'remote-only', base: 'main' }] });
  assert.equal(links.length, 1);
  assert.equal(links[0].branch, 'remote-only');
});
