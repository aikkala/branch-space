// Run with: npm test — checks the short stub from a branch's end-dot to where open PRs would land on it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layout, prLinks, prStubs, openPrList, DX } from '../web/src/layout.js';
import { visiblePrLinks } from '../web/src/forkPrs.js';

const c = (sha, ...parents) => ({ sha, parents, time: 0, author: 'x', subject: sha });
const commits = [c('a'), c('b', 'a'), c('m3', 'b'), c('f1', 'b'), c('f2', 'f1'), c('f3', 'f2'), c('g1', 'f3'), c('g2', 'g1'), c('h1', 'b')];
// Wide labels push the PR lines past the target's latest commit, so they land on rings.
const labelWidth = () => 150;
const make = (extraBranches = []) => layout({
  commits,
  branches: [{ name: 'main', sha: 'm3' }, { name: 'feature', sha: 'f3' }, { name: 'other', sha: 'g2' }, { name: 'hot', sha: 'h1' }, ...extraBranches],
  remoteBranches: [],
  defaultBranch: 'main',
  labelWidth,
});
const g = make();
const line = (name) => g.lines.find((l) => l.name === name);
const open = (prs) => prLinks({ lines: g.lines, prs, labelWidth });
const pr = (number, base = 'main') => ({ number, base, state: 'open' });

test("a PR's landing ring sits on a stub drawn from the target's latest commit, in the target's own line", () => {
  const links = open({ feature: pr(1) });
  assert.ok(links[0].landing, 'the ring is past the target\'s latest commit');
  assert.equal(links[0].target, 'main');
  const stubs = prStubs(links, g.lines);
  assert.equal(stubs.length, 1);
  const [s] = stubs;
  assert.equal(s.line, 'main');
  assert.deepEqual(s.from, line('main').tip);
  assert.equal(s.to.x, links[0].landing.x);
  assert.equal(s.to.y, line('main').tip.y);
  assert.match(s.d, /^M[\d.-]+,[\d.-]+ L[\d.-]+,[\d.-]+$/, 'a plain straight stretch, not dashed');
});

test('a PR that lands on the target\'s end-dot itself needs no stub', () => {
  const links = prLinks({ lines: g.lines, prs: { feature: pr(2, 'other') } });
  assert.equal(links[0].landing, null);
  assert.deepEqual(prStubs(links, g.lines), []);
});

test('several PRs into the same branch share one stub that reaches the farthest ring', () => {
  const links = open({ feature: pr(1), other: pr(2), hot: pr(3) });
  const rings = links.filter((l) => l.landing);
  assert.ok(rings.length >= 2, 'more than one ring on main');
  const stubs = prStubs(links, g.lines);
  assert.equal(stubs.filter((s) => s.line === 'main').length, 1, 'one stub for main');
  const far = Math.max(...rings.map((l) => l.landing.x));
  assert.equal(stubs.find((s) => s.line === 'main').to.x, far);
  for (const l of rings) assert.ok(l.landing.x >= line('main').tip.x + 1 && l.landing.x <= far, 'each ring sits on the stub');
});

test("PRs into another branch than main get that branch's stub, from its latest commit", () => {
  const links = open({ feature: pr(1), hot: pr(3, 'other') });
  const stubs = prStubs(links, g.lines);
  const onOther = stubs.find((s) => s.line === 'other');
  assert.ok(links.find((l) => l.number === 3).landing, 'hot reaches further right than other');
  assert.deepEqual(onOther.from, line('other').tip);
  assert.equal(onOther.to.y, line('other').tip.y);
  assert.equal(new Set(stubs.map((s) => s.line)).size, stubs.length, 'never two stubs on one branch');
});

test('hiding PR lines takes the stub along, unless another shown PR lands there', () => {
  const links = open({ feature: pr(1), other: pr(2) });
  assert.equal(prStubs(links, g.lines).length, 1);
  const one = visiblePrLinks(links, ['#1']);
  const stubs = prStubs(one, g.lines);
  assert.equal(stubs.length, 1, 'PR #2 still lands on main');
  assert.equal(stubs[0].to.x, one[0].landing.x, 'it now only reaches PR #2\'s ring');
  assert.deepEqual(prStubs(visiblePrLinks(links, ['#1', '#2']), g.lines), []);
  assert.deepEqual(prStubs([], g.lines), []);
});

test('PRs from someone else\'s copy land on a stub too', () => {
  const fg = layout({
    commits, branches: [{ name: 'main', sha: 'm3' }], defaultBranch: 'main',
    forkPrs: [{ number: 12, base: 'main', branch: 'x', owner: 'bo', title: 'T', from: 'b', headTime: 5 }],
  });
  const links = prLinks({ lines: fg.lines, forkLines: fg.forkLines, defaultBranch: 'main' });
  assert.equal(links[0].fork, true);
  assert.equal(links[0].target, 'main');
  assert.ok(links[0].landing);
  const [s] = prStubs(links, fg.lines);
  assert.equal(s.line, 'main');
  assert.deepEqual(s.from, fg.lines.find((l) => l.name === 'main').tip);
  assert.equal(s.to.x, links[0].landing.x);
  assert.ok(s.to.x >= s.from.x + 1 && DX > 0);
});

test("a PR whose newest commit is newer than main's lands one column after it, so main's stub is short", () => {
  const cc = (sha, ...parents) => ({ sha, parents, time: 0, author: 'x', subject: sha });
  // main ends at m1; feature/a-very-long-branch-name has three newer commits and a long name.
  const cs = [cc('a'), cc('b', 'a'), cc('m1', 'b'), cc('f1', 'b'), cc('f2', 'f1'), cc('f3', 'f2')];
  const name = 'feature/a-very-long-branch-name';
  const prs = { [name]: { number: 41, base: 'main', state: 'open' } };
  // ("main" itself is short, so the curve stays clear of its label above main.)
  const labelWidth = (n) => (n === 'main' ? 40 : 300);
  const g = layout({ commits: cs, branches: [{ name: 'main', sha: 'm1' }, { name, sha: 'f3' }], defaultBranch: 'main', labelWidth, pullRequests: openPrList({ prs }) });
  const links = prLinks({ lines: g.lines, prs, labelWidth });
  const [s] = prStubs(links, g.lines);
  const main = g.lines.find((l) => l.name === 'main');
  assert.deepEqual(s.from, main.tip);
  assert.equal(s.to.x, g.nodes.get('f3').x + DX, "it reaches one column past the PR's newest commit");
  assert.ok(s.to.x - s.from.x <= 4 * DX, 'not out past the long name');
});
