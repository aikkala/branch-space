// Run with: npm test — checks the dashed "proposed merge" lines drawn for open PRs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layout, prLinks, prClash, DX } from '../web/src/layout.js';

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

test('prClash: GitHub, the app\'s own check, or the check against the main line can each say a PR clashes', () => {
  const none = prClash({ base: 'main', defaultBranch: 'main', tipSha: 'f2' });
  assert.deepEqual(none, { conflict: false, githubSays: null, githubStale: false });
  // GitHub's answer, for the tip it checked
  const gh = prClash({ base: 'main', githubPr: { mergeable: 'CONFLICTING', headSha: 'f2' }, tipSha: 'f2' });
  assert.equal(gh.conflict, true);
  assert.equal(gh.githubSays, 'conflict');
  assert.equal(prClash({ base: 'main', githubPr: { mergeable: 'MERGEABLE', headSha: 'f2' }, tipSha: 'f2' }).githubSays, 'clean');
  assert.equal(prClash({ base: 'main', githubPr: { mergeable: 'UNKNOWN', headSha: 'f2' }, tipSha: 'f2' }).conflict, false);
  // the app's own check of a PR it made
  assert.equal(prClash({ base: 'develop', prVsBase: { status: 'conflict' } }).conflict, true);
  assert.equal(prClash({ base: 'develop', prVsBase: { status: 'clean' } }).conflict, false);
  // the branch's check against the main line counts only when the PR goes into the main line
  assert.equal(prClash({ base: 'main', defaultBranch: 'main', vsDefault: { status: 'conflict' } }).conflict, true);
  assert.equal(prClash({ base: 'develop', defaultBranch: 'main', vsDefault: { status: 'conflict' } }).conflict, false);
});

test("prClash: GitHub's answer for an older tip of the branch isn't trusted", () => {
  const stale = prClash({ base: 'main', githubPr: { mergeable: 'CONFLICTING', headSha: 'old' }, tipSha: 'f2' });
  assert.deepEqual(stale, { conflict: false, githubSays: null, githubStale: true });
  // …but the other checks still count
  assert.equal(prClash({ base: 'main', githubPr: { mergeable: 'CONFLICTING', headSha: 'old' }, tipSha: 'f2', prVsBase: { status: 'conflict' } }).conflict, true);
  assert.equal(prClash({ base: 'main', githubPr: { mergeable: 'CONFLICTING', headSha: null }, tipSha: 'f2' }).conflict, false);
});

test('PR lines say whether they clash, also for PRs opened on GitHub', () => {
  const githubPrs = [
    { number: 7, branch: 'other', base: 'main', mergeable: 'CONFLICTING', headSha: 'g1' },
    { number: 8, branch: 'feature', base: 'main', mergeable: 'CONFLICTING', headSha: 'f1' }, // GitHub checked an older tip
  ];
  let links = prLinks({ lines: graph.lines, githubPrs, defaultBranch: 'main' });
  assert.deepEqual(links.map((l) => [l.branch, l.conflict, l.githubStale]), [['other', true, false], ['feature', false, true]]);
  // the branch's own check against main makes feature's line red too; a PR made here uses the app's own check
  links = prLinks({ lines: graph.lines, githubPrs, defaultBranch: 'main', vsDefault: { feature: { status: 'conflict' } } });
  assert.equal(links.find((l) => l.branch === 'feature').conflict, true);
  links = prLinks({
    lines: graph.lines,
    prs: { feature: { number: 8, base: 'other', state: 'open' } },
    prVsBase: { feature: { status: 'conflict' } },
  });
  assert.deepEqual(links.map((l) => [l.branch, l.conflict]), [['feature', true]]);
});

// A PR opened on GitHub whose branch is here only as GitHub's copy, drawn as origin/feature-x.
const remoteOnly = layout({
  commits: [c('a'), c('b', 'a'), c('r1', 'b'), c('m2', 'b')],
  branches: [{ name: 'main', sha: 'm2' }],
  remoteBranches: [{ name: 'origin/feature-x', sha: 'r1', remote: 'origin', branch: 'feature-x' }],
  defaultBranch: 'main',
});
const ghPr = (extra = {}) => [{ number: 21, branch: 'feature-x', base: 'main', title: 'From GitHub', ...extra }];

test('a PR whose branch is only drawn as origin/<name> is selected by the drawn name', () => {
  const [l] = prLinks({ lines: remoteOnly.lines, githubPrs: ghPr(), defaultBranch: 'main' });
  assert.equal(l.branch, 'feature-x');
  assert.equal(l.line, 'origin/feature-x');
  assert.equal(l.conflict, false);
  // A branch here keeps its own name as the line to select.
  assert.equal(prLinks({ lines: graph.lines, prs: { feature: { number: 1, base: 'main', state: 'open' } } })[0].line, 'feature');
});

test("a GitHub-only PR's line is red when its branch clashes with the main line", () => {
  const conflicting = prLinks({
    lines: remoteOnly.lines,
    githubPrs: ghPr(),
    defaultBranch: 'main',
    vsDefault: {},
    remoteVsDefault: { 'origin/feature-x': { status: 'conflict', files: ['a.txt'] } },
  });
  assert.equal(conflicting[0].conflict, true);
  const clean = prLinks({
    lines: remoteOnly.lines,
    githubPrs: ghPr(),
    defaultBranch: 'main',
    remoteVsDefault: { 'origin/feature-x': { status: 'clean' } },
  });
  assert.equal(clean[0].conflict, false);
  // Looked up under the drawn name, not the plain one.
  const plain = prLinks({ lines: remoteOnly.lines, githubPrs: ghPr(), defaultBranch: 'main', vsDefault: { 'feature-x': { status: 'conflict' } } });
  assert.equal(plain[0].conflict, false);
});

test("a GitHub-only PR's line is red when GitHub says it clashes for the drawn tip", () => {
  const [l] = prLinks({ lines: remoteOnly.lines, githubPrs: ghPr({ mergeable: 'CONFLICTING', headSha: 'r1' }), defaultBranch: 'main' });
  assert.equal(l.conflict, true);
  assert.equal(l.githubSays, 'conflict');
  const [old] = prLinks({ lines: remoteOnly.lines, githubPrs: ghPr({ mergeable: 'CONFLICTING', headSha: 'zz' }), defaultBranch: 'main' });
  assert.equal(old.conflict, false);
  assert.equal(old.githubStale, true);
  const [unknown] = prLinks({ lines: remoteOnly.lines, githubPrs: ghPr({ mergeable: 'UNKNOWN', headSha: 'r1' }), defaultBranch: 'main' });
  assert.equal(unknown.conflict, false);
  assert.equal(unknown.githubSays, null);
});

test("prClash: the app's own record of a GitHub-only PR is still found under the plain name", () => {
  const [l] = prLinks({
    lines: remoteOnly.lines,
    prs: { 'feature-x': { number: 21, base: 'main', state: 'open' } },
    prVsBase: { 'feature-x': { status: 'conflict' } },
    defaultBranch: 'main',
  });
  assert.equal(l.line, 'origin/feature-x');
  assert.equal(l.conflict, true);
});
