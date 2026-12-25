// Run with: npm test — checks the dashed "proposed merge" lines drawn for open PRs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keepGoodOverview, knownGithubPrs } from '../web/src/githubKeep.js';
import { layout, prLinks, prLinkReview, prClash, openPrList, goingInLanded, prRoute, mergePath, DX } from '../web/src/layout.js';

const c = (sha, ...parents) => ({ sha, parents, time: 0, author: 'x', subject: sha });
const commits = [c('a'), c('b', 'a'), c('f1', 'b'), c('f2', 'f1'), c('m3', 'b'), c('g1', 'b')];
const graph = layout({
  commits,
  branches: [{ name: 'main', sha: 'm3' }, { name: 'feature', sha: 'f2' }, { name: 'other', sha: 'g1' }],
  remoteBranches: [],
  defaultBranch: 'main',
});
const line = (name) => graph.lines.find((l) => l.name === name);
/** Whether a PR link starts on that drawn line: at its newest commit or at its end-dot (see prRoute). */
const startsOn = (l, drawn) => [drawn.head, drawn.tip].some((p) => p.x === l.from.x && p.y === l.from.y);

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

test("an open PR's dashed line gets its lane to itself until it turns into the branch it goes into", () => {
  // `feature` is short and old; main runs on far to the right, and `later` starts after `feature` ended, so it would
  // normally share feature's lane — right where feature's dashed line runs on towards main's end.
  const cs = [c('a'), c('b', 'a'), c('f1', 'b'), c('m1', 'b'), c('m2', 'm1'), c('m3', 'm2'), c('m4', 'm3'), c('m5', 'm4'),
    c('m6', 'm5'), c('m7', 'm6'), c('m8', 'm7'), c('m9', 'm8'), c('l1', 'm9'), c('m10', 'm9')];
  const input = {
    commits: cs,
    branches: [{ name: 'main', sha: 'm10' }, { name: 'feature', sha: 'f1' }, { name: 'later', sha: 'l1' }],
    defaultBranch: 'main',
    labelWidth: () => 40,
  };
  const plain = layout(input);
  const lane = (g, name) => g.lines.find((l) => l.name === name).lane;
  assert.equal(lane(plain, 'feature'), lane(plain, 'later'), 'without a PR the two share a lane');

  const prs = { feature: { number: 13, base: 'main', state: 'open' } };
  const g = layout({ ...input, pullRequests: openPrList({ prs }) });
  assert.notEqual(lane(g, 'feature'), lane(g, 'later'), 'with the PR, the later branch moves off the dashed line');
  const [link] = prLinks({ lines: g.lines, prs });
  const later = g.lines.find((l) => l.name === 'later');
  const fy = g.lines.find((l) => l.name === 'feature').tip.y;
  for (const p of later.points) assert.ok(p.y !== fy || p.x > link.to.x, 'nothing else on the dashed line\'s stretch');
});

test('openPrList: GitHub PRs and ones made here, a record here winning', () => {
  const list = openPrList({
    prs: { a: { number: 1, base: 'main', state: 'open' }, b: { number: 2, base: 'main', state: 'merged' } },
    githubPrs: [{ number: 2, branch: 'b', base: 'main' }, { number: 3, branch: 'c', base: 'dev' }, { number: 4, branch: 'd', base: 'main', fromFork: true }],
  });
  assert.deepEqual(list.map((p) => [p.branch, p.number, p.base]).sort(), [['a', 1, 'main'], ['c', 3, 'dev']]);
});

test("a PR whose newest commit is newer than main's end curves off that commit and lands one column later, on a ring", () => {
  // feature/long-name's newest commit (f3) is newer than main's (m1): like a squash-merge line, the dashed line leaves
  // that commit, before the end-dot and the long name, and lands a column further right on main's row.
  const cs = [c('a'), c('b', 'a'), c('m1', 'b'), c('f1', 'b'), c('f2', 'f1'), c('f3', 'f2')];
  const labelWidth = (name) => name.length * 7;
  const prs = { 'feature/long-name': { number: 3, base: 'main', state: 'open' } };
  const g = layout({
    commits: cs,
    branches: [{ name: 'main', sha: 'm1' }, { name: 'feature/long-name', sha: 'f3' }],
    defaultBranch: 'main',
    labelWidth,
    pullRequests: openPrList({ prs }),
  });
  const feature = g.lines.find((l) => l.name === 'feature/long-name');
  const main = g.lines.find((l) => l.name === 'main');
  assert.ok(feature.head.x > main.tip.x, "the branch's newest commit is right of main's end-dot");
  const [l] = prLinks({ lines: g.lines, prs, labelWidth });
  assert.deepEqual(l.from, feature.head, 'starts at the newest commit, not the end-dot');
  assert.deepEqual(l.to, { x: feature.head.x + DX, y: main.tip.y }, 'lands one column later, on main\'s row');
  assert.deepEqual(l.landing, l.to, 'past main\'s end-dot, so the landing is marked with a ring');
  assert.ok(l.to.x < feature.tip.x + 18 + labelWidth('feature/long-name'), 'no long stretch past the name');
  // One S-curve straight off the commit: nothing of it runs on along the branch's own row past that commit.
  assert.equal(l.d, `M${l.from.x},${l.from.y} L${l.from.x},${l.from.y} C${l.from.x + DX / 2},${l.from.y} ${l.to.x - DX / 2},${l.to.y} ${l.to.x},${l.to.y}`);
  assert.ok(l.points.every((p) => p.y !== feature.tip.y || p.x <= l.from.x), "no stretch along its own row");
  assert.ok(l.points.every((p) => p.x >= l.from.x && p.x <= l.to.x));
  assert.equal(l.arrow, undefined, 'no arrowhead: the moving dashes show the way');
  // Its label goes on the bend, between the two rows.
  assert.deepEqual(l.mid, { x: l.from.x + DX / 2, y: (l.from.y + l.to.y) / 2 });
  assert.ok(g.width >= l.to.x, 'the picture is wide enough to show where the line lands');
  // Without label widths it is the same line.
  assert.deepEqual(prLinks({ lines: g.lines, prs })[0].to, l.to);
});

test("a PR's line follows the theme's shape: square bends for the wire and pipe themes, as squash-merge lines", () => {
  const cs = [c('a'), c('b', 'a'), c('m1', 'b'), c('f1', 'b'), c('f2', 'f1')];
  const prs = { feature: { number: 3, base: 'main', state: 'open' } };
  const g = layout({ commits: cs, branches: [{ name: 'main', sha: 'm1' }, { name: 'feature', sha: 'f2' }], defaultBranch: 'main', pullRequests: openPrList({ prs }) });
  for (const shape of ['curve', 'trace', 'pipe']) {
    const [l] = prLinks({ lines: g.lines, prs, shape });
    // (mergePath leaves out a straight stretch that is empty, as here, where the line curves off the newest commit.)
    assert.equal(l.d.replace(/^M([^ ]+) L\1 /, "M$1 "), mergePath(l.from, l.to, shape), shape);
    assert.ok(l.d.startsWith(`M${l.from.x},${l.from.y} L`), `${shape}: always one straight stretch first, so a lane-slide can morph it`);
    if (shape === 'curve') assert.match(l.d, / C/);
    else assert.doesNotMatch(l.d, / C/, `${shape} has no S-curve`);
    assert.deepEqual(l.points.at(-1), l.to);
  }
});

test("a PR into a branch that went on past it runs on past its name, then curves into that branch's end-dot", () => {
  // feature (f1) is old; main went on for several commits, so the line runs from feature's end-dot along its own row,
  // clear of its name, and curves into main's end-dot over the last column, with no ring.
  const cs = [c('a'), c('b', 'a'), c('f1', 'b'), c('m1', 'b'), c('m2', 'm1'), c('m3', 'm2'), c('m4', 'm3'), c('m5', 'm4'), c('m6', 'm5'), c('m7', 'm6')];
  const labelWidth = () => 60;
  const prs = { feature: { number: 4, base: 'main', state: 'open' } };
  const g = layout({ commits: cs, branches: [{ name: 'main', sha: 'm7' }, { name: 'feature', sha: 'f1' }], defaultBranch: 'main', labelWidth, pullRequests: openPrList({ prs }) });
  const feature = g.lines.find((l) => l.name === 'feature');
  const main = g.lines.find((l) => l.name === 'main');
  const [l] = prLinks({ lines: g.lines, prs, labelWidth });
  assert.deepEqual(l.from, feature.tip, 'from the end-dot');
  assert.deepEqual(l.to, main.tip, "into main's end-dot");
  assert.equal(l.landing, null, 'no ring');
  const nameEnd = feature.tip.x + 18 + 60;
  assert.ok(main.tip.x - DX >= nameEnd, 'the bend starts after the name');
  assert.equal(l.d, `M${l.from.x},${l.from.y} L${main.tip.x - DX},${l.from.y} C${main.tip.x - DX / 2},${l.from.y} ${main.tip.x - DX / 2},${main.tip.y} ${main.tip.x},${main.tip.y}`);
  // Its label sits on the clear straight stretch after the name.
  assert.equal(l.mid.y, feature.tip.y);
  assert.ok(l.mid.x > nameEnd && l.mid.x < main.tip.x - DX);
});

test("when the branch's name reaches past where the line would bend into main's end, it runs past the name and lands on a ring", () => {
  // main's end-dot is just right of feature/long-name's newest commit, but the name reaches well past it.
  const cs = [c('a'), c('b', 'a'), c('f1', 'b'), c('f2', 'f1'), c('f3', 'f2'), c('m1', 'b')];
  const labelWidth = (name) => name.length * 7;
  const prs = { 'feature/long-name': { number: 3, base: 'main', state: 'open' } };
  const g = layout({ commits: cs, branches: [{ name: 'main', sha: 'm1' }, { name: 'feature/long-name', sha: 'f3' }], defaultBranch: 'main', labelWidth, pullRequests: openPrList({ prs }) });
  const feature = g.lines.find((l) => l.name === 'feature/long-name');
  const main = g.lines.find((l) => l.name === 'main');
  assert.ok(feature.head.x < main.tip.x, 'main ends right of the newest commit');
  const [l] = prLinks({ lines: g.lines, prs, labelWidth });
  const nameEnd = feature.tip.x + 18 + labelWidth('feature/long-name');
  assert.deepEqual(l.from, feature.tip);
  assert.ok(l.to.x - DX >= nameEnd, 'the bend starts after the name has ended');
  assert.ok(l.to.x > main.tip.x);
  assert.deepEqual(l.landing, l.to, 'the meeting point past main is marked');
  assert.equal((l.d.match(/M/g) ?? []).length, 1, 'one stroke, from the branch');
  assert.ok(g.width >= l.to.x, 'the picture is wide enough to show where the line lands');
  // Without label widths it still works, bending right after the end-dot.
  assert.equal(prLinks({ lines: g.lines, prs })[0].to.x, Math.max(main.tip.x, feature.tip.x + DX));
});

test("prRoute: curving off the newest commit, running past the name into the end-dot, or landing past it", () => {
  const dstTip = { x: 300, y: 0 };
  // newest commit right of the other's end-dot
  assert.deepEqual(prRoute({ head: { x: 320, y: -78 }, tip: { x: 355, y: -78 }, nameEnd: 600, dstTip }), { from: { x: 320, y: -78 }, to: { x: 320 + DX, y: 0 }, landing: { x: 320 + DX, y: 0 }, curvesOff: true });
  // the other branch went on, and the name ends in time
  assert.deepEqual(prRoute({ head: { x: 100, y: -78 }, tip: { x: 135, y: -78 }, nameEnd: 200, dstTip }), { from: { x: 135, y: -78 }, to: dstTip, landing: null, curvesOff: false });
  // the name reaches past the other's end-dot less a column
  const r = prRoute({ head: { x: 256, y: -78 }, tip: { x: 291, y: -78 }, nameEnd: 400, dstTip });
  assert.deepEqual([r.from, r.to, r.landing, r.curvesOff], [{ x: 291, y: -78 }, { x: 400 + DX, y: 0 }, { x: 400 + DX, y: 0 }, false]);
  // a line without an end-dot of its own (no commits of its own) always runs from its end
  assert.equal(prRoute({ head: null, tip: { x: 320, y: -78 }, nameEnd: 400, dstTip }).curvesOff, false);
  // in columns, as layout uses it
  assert.deepEqual(prRoute({ head: { x: 5 }, tip: { x: 5.55 }, nameEnd: 9, dstTip: { x: 2.55 }, dx: 1 }).to, { x: 6, y: undefined });
});

test("a PR curving off its newest commit keeps no stretch of its row: the lane is free again after the name", () => {
  // feature's PR goes into zdev, which ended before feature's newest commit, so its line curves off that commit. `later`
  // starts on main three columns after feature's newest commit, and may take feature's row once the label is past.
  const cs = [c('a'), c('b', 'a'), c('d1', 'b'), c('f1', 'b'), c('m1', 'b'), c('m2', 'm1'), c('m3', 'm2'), c('l1', 'm3'), c('m4', 'm3')];
  const input = {
    commits: cs,
    branches: [{ name: 'main', sha: 'm4' }, { name: 'zdev', sha: 'd1' }, { name: 'feature', sha: 'f1' }, { name: 'later', sha: 'l1' }],
    defaultBranch: 'main',
    labelWidth: () => 40,
  };
  const lane = (g, name) => g.lines.find((l) => l.name === name).lane;
  const plain = layout(input);
  assert.equal(lane(plain, 'later'), lane(plain, 'feature'), 'without a PR the two share a row');
  const prs = { feature: { number: 9, base: 'zdev', state: 'open' } };
  const g = layout({ ...input, pullRequests: openPrList({ prs }) });
  assert.equal(lane(g, 'later'), lane(g, 'feature'), 'with the PR they still do');
  const [l] = prLinks({ lines: g.lines, prs, labelWidth: input.labelWidth });
  assert.equal(l.from.x, g.nodes.get('f1').x);
  assert.equal(l.to.x, g.nodes.get('f1').x + DX);
});

test("a PR's dashed line turns right after the name's row, not after the long small text under it", () => {
  // main ends just past the branch's newest commit, so the line runs on past the name (see prRoute).
  const cs = [c('a'), c('b', 'a'), c('f1', 'b'), c('f2', 'f1'), c('f3', 'f2'), c('m1', 'b')];
  const name = 'feature/a-rather-long-branch-name';
  // The name row is 200px wide; under it a "Claude working · …" line reserves 400px.
  // (main's own label is short: its notes are not what this is about.)
  const labelWidth = (n, { nameRow } = {}) => (n === 'main' ? 40 : nameRow ? 200 : 400);
  const prs = { [name]: { number: 5, base: 'main', state: 'open' } };
  const g = layout({
    commits: cs,
    branches: [{ name: 'main', sha: 'm1' }, { name, sha: 'f3' }],
    defaultBranch: 'main',
    labelWidth,
    pullRequests: openPrList({ prs }),
  });
  const feature = g.lines.find((l) => l.name === name);
  const [l] = prLinks({ lines: g.lines, prs, labelWidth });
  const turn = l.to.x - DX;
  const nameRowEnd = feature.tip.x + 18 + 200;
  assert.ok(turn >= nameRowEnd, 'still clears the name and the notes after it');
  assert.ok(turn <= nameRowEnd + 16, 'turns soon after the name row ends');
  assert.ok(turn < feature.tip.x + 18 + 400, 'does not wait for the small text under the name to end');
  assert.ok(g.width >= l.to.x, 'the picture is still wide enough to show where it lands');
});

test("a PR followed here goes by the app's own word from GitHub, which is set aside right after a fix was sent", () => {
  // GitHub's list still says "clashes" about the new tip (it hasn't looked again yet), but the app's record, asked
  // since, says it fits now.
  const githubPrs = [{ number: 8, branch: 'feature', base: 'main', mergeable: 'CONFLICTING', headSha: 'f2' }];
  const record = { number: 8, base: 'main', state: 'open', mergeable: 'MERGEABLE', mergeableSha: 'f2' };
  const [link] = prLinks({ lines: graph.lines, prs: { feature: record }, githubPrs });
  assert.equal(link.conflict, false);
  assert.equal(link.githubSays, 'clean');
  // Without an answer of its own (just sent, not asked yet) GitHub's list counts as before.
  const [listOnly] = prLinks({ lines: graph.lines, prs: { feature: { number: 8, base: 'main', state: 'open' } }, githubPrs });
  assert.equal(listOnly.conflict, true);
});

test("clicking a PR line's number opens that PR's review, with its title, branch and target known at once", () => {
  const [l] = prLinks({ lines: graph.lines, prs: { feature: { number: 12, base: 'main', state: 'open', title: 'Add x' } } });
  assert.deepEqual(prLinkReview(l), { number: 12, hint: { title: 'Add x', branch: 'feature', base: 'main' } });
  assert.equal(prLinkReview({ branch: 'feature', base: 'main', number: null }), null, 'no PR number yet: nothing to open');
  assert.equal(prLinkReview(null), null);
});

test('a PR followed on another local branch than GitHub names gets only one line', () => {
  const githubPrs = [{ number: 16, branch: 'feature', base: 'main', mergeable: 'CONFLICTING', headSha: 'f2' }];
  const prs = { other: { number: 16, base: 'main', state: 'open', title: 'T' } };
  assert.deepEqual(openPrList({ prs, githubPrs }).map((p) => p.branch), ['other']);
  // Still two different PRs when the numbers differ, and GitHub-only PRs keep their line.
  assert.equal(openPrList({ prs: { other: { number: 17, base: 'main', state: 'open' } }, githubPrs }).length, 2);
  assert.equal(openPrList({ prs: {}, githubPrs }).length, 1);
  // A record here that is closed still hides the PR on its own branch.
  assert.equal(openPrList({ prs: { feature: { number: 16, base: 'main', state: 'closed' } }, githubPrs }).length, 0);
  // Links: one line, from the followed branch, still red because GitHub says so for its tip.
  const links = prLinks({ lines: graph.lines, prs, githubPrs });
  assert.equal(links.filter((l) => l.number === 16).length, 1);
  assert.equal(links[0].line, 'other');
});

// The PR's branch here is only behind GitHub's copy (the clash was fixed and sent from another copy of the project):
// `pr` here still has the old, clashing commit p1; GitHub's copy has p1 then the fix p2.
const behindCommits = [c('a'), c('b', 'a'), c('m2', 'b'), c('p1', 'b'), c('p2', 'p1', 'm2')];
const behindRemote = [{ name: 'origin/pr', sha: 'p2', remote: 'origin', branch: 'pr' }];
const behindCmp = { 'origin/pr': { local: 'pr', ahead: 1, behind: 0 } };
const behindGraph = (remoteVsLocal) => layout({
  commits: behindCommits,
  branches: [{ name: 'main', sha: 'm2' }, { name: 'pr', sha: 'p1' }],
  remoteBranches: behindRemote,
  remoteVsLocal,
  defaultBranch: 'main',
  pullRequests: [{ branch: 'pr', base: 'main' }],
});

test("a PR whose branch here is only behind GitHub's copy is drawn from that copy, coloured by it", () => {
  const g = behindGraph(behindCmp);
  const remoteLine = g.lines.find((l) => l.name === 'origin/pr');
  const [l] = prLinks({
    lines: g.lines,
    prs: { pr: { number: 16, base: 'main', state: 'open', mergeable: 'CONFLICTING', mergeableSha: 'p1' } },
    githubPrs: [{ number: 16, branch: 'pr', base: 'main', mergeable: 'MERGEABLE', headSha: 'p2' }],
    prVsBase: { pr: { status: 'conflict', files: ['x.txt'] } }, // the old version here clashes
    vsDefault: { pr: { status: 'conflict', files: ['x.txt'] } },
    remoteVsDefault: { 'origin/pr': { status: 'clean' } },
    remoteVsLocal: behindCmp,
    defaultBranch: 'main',
  });
  assert.equal(l.line, 'origin/pr');
  assert.equal(l.branch, 'pr');
  assert.equal(l.behindHere, true);
  assert.ok(startsOn(l, remoteLine), "drawn from GitHub's copy");
  assert.equal(l.conflict, false, "the old version here doesn't make GitHub's PR red");
  assert.equal(l.githubSays, 'clean');
  // GitHub's copy itself clashing with the main line still shows.
  const [red] = prLinks({
    lines: g.lines,
    githubPrs: [{ number: 16, branch: 'pr', base: 'main' }],
    remoteVsDefault: { 'origin/pr': { status: 'conflict', files: ['x.txt'] } },
    remoteVsLocal: behindCmp,
    defaultBranch: 'main',
  });
  assert.equal(red.conflict, true);
});

test('a PR whose branch here has changes of its own keeps its line on the branch here', () => {
  for (const cmp of [{ local: 'pr', ahead: 1, behind: 2 }, { local: 'pr', ahead: 0, behind: 1 }, { local: 'pr', ahead: 0, behind: 0 }]) {
    const remoteVsLocal = { 'origin/pr': cmp };
    const g = behindGraph(remoteVsLocal);
    const [l] = prLinks({
      lines: g.lines,
      prs: { pr: { number: 16, base: 'main', state: 'open' } },
      prVsBase: { pr: { status: 'conflict', files: ['x.txt'] } },
      remoteVsDefault: { 'origin/pr': { status: 'clean' } },
      remoteVsLocal,
      defaultBranch: 'main',
    });
    assert.equal(l.line, 'pr', JSON.stringify(cmp));
    assert.equal(l.behindHere, false);
    assert.ok(startsOn(l, g.lines.find((x) => x.name === 'pr')));
    assert.equal(l.conflict, true, 'the check of the branch here still counts');
  }
});

test('without a comparison the PR line stays on the branch here', () => {
  const g = behindGraph({});
  const [l] = prLinks({ lines: g.lines, prs: { pr: { number: 16, base: 'main', state: 'open' } } });
  assert.equal(l.line, 'pr');
});

test("the layout keeps the stretch after GitHub's newer copy clear for the dashed line, not after the branch here", () => {
  // (main's own label short, so the line curving off GitHub's copy's newest commit stays clear of it.)
  const wide = (name) => (name === 'main' ? 40 : 400);
  const lay = (remoteVsLocal) => layout({ commits: behindCommits, branches: [{ name: 'main', sha: 'm2' }, { name: 'pr', sha: 'p1' }], remoteBranches: behindRemote,
    remoteVsLocal, defaultBranch: 'main', pullRequests: [{ branch: 'pr', base: 'main' }], labelWidth: wide });
  // GitHub's copy ends a column further right than the branch here, so its dashed line reaches one column further.
  assert.equal(lay(behindCmp).width - lay({}).width, DX);
});

test('newerRemoteCopy: only a branch strictly behind its copy on GitHub', async () => {
  const { newerRemoteCopy } = await import('../web/src/layout.js');
  assert.equal(newerRemoteCopy('pr', behindCmp), 'origin/pr');
  assert.equal(newerRemoteCopy('pr', { 'origin/pr': { local: 'pr', ahead: 2, behind: 1 } }), null);
  assert.equal(newerRemoteCopy('pr', { 'origin/pr': { local: 'pr', ahead: 0, behind: 3 } }), null);
  assert.equal(newerRemoteCopy('pr', { 'origin/pr': { local: null, ahead: 0, behind: 0 } }), null);
  assert.equal(newerRemoteCopy('pr', undefined), null);
});

test('a PR going in is left out once its base here already has it, instead of sliding to the base\'s new commit', () => {
  // PR #12 (feature → main) was accepted: main here has just moved on to a merge commit that holds it.
  const after = layout({
    commits: [...commits, c('m4', 'm3', 'f2')],
    branches: [{ name: 'main', sha: 'm4' }, { name: 'feature', sha: 'f2' }, { name: 'other', sha: 'g1' }],
    remoteBranches: [],
    defaultBranch: 'main',
  });
  const prs = { feature: { number: 12, base: 'main', state: 'merged', title: 'Add x' } };
  const goingIn = [{ number: 12, branch: 'feature', base: 'main', title: 'Add x' }];
  // Before main has it: drawn, marked going in.
  const going = prLinks({ lines: graph.lines, prs, goingIn, defaultBranch: 'main', vsDefault: { feature: { status: 'clean' } } });
  assert.deepEqual(going.map((l) => [l.number, l.goingIn]), [[12, true]]);
  // Main here has it (the server's comparison says 'merged'): no line, so nothing follows main's end-dot.
  assert.deepEqual(prLinks({ lines: after.lines, prs, goingIn, defaultBranch: 'main', vsDefault: { feature: { status: 'merged' } } }), []);
  // The same for a PR drawn from GitHub's copy only (remoteVsDefault), and one into another branch (mergedInto).
  const remoteOnly = layout({
    commits: [...commits, c('m4', 'm3', 'f2')],
    branches: [{ name: 'main', sha: 'm4' }],
    remoteBranches: [{ name: 'origin/feature', branch: 'feature', remote: 'origin', sha: 'f2' }],
    defaultBranch: 'main',
  });
  assert.equal(prLinks({ lines: remoteOnly.lines, goingIn, defaultBranch: 'main', remoteVsDefault: { 'origin/feature': { status: 'clean' } } }).length, 1);
  assert.deepEqual(prLinks({ lines: remoteOnly.lines, goingIn, defaultBranch: 'main', remoteVsDefault: { 'origin/feature': { status: 'merged' } } }), []);
  const intoOther = [{ number: 13, branch: 'feature', base: 'other' }];
  assert.equal(prLinks({ lines: graph.lines, goingIn: intoOther, defaultBranch: 'main' }).length, 1);
  assert.deepEqual(prLinks({ lines: graph.lines, goingIn: intoOther, defaultBranch: 'main', mergedInto: { feature: ['other'] } }), []);
  // A PR that is simply open is drawn as before, whatever the comparison says (only lines going in are left out).
  const open = { feature: { number: 12, base: 'main', state: 'open' } };
  assert.equal(prLinks({ lines: after.lines, prs: open, defaultBranch: 'main', vsDefault: { feature: { status: 'merged' } } }).length, 1);
});

test('whether a PR going in is in its base here already', () => {
  assert.equal(goingInLanded('feature', 'main', { defaultBranch: 'main', vsDefault: { feature: { status: 'merged' } } }), true);
  assert.equal(goingInLanded('feature', 'main', { defaultBranch: 'main', vsDefault: { feature: { status: 'clean', fastForward: true } } }), false);
  assert.equal(goingInLanded('origin/feature', 'main', { defaultBranch: 'main', remoteVsDefault: { 'origin/feature': { status: 'merged' } } }), true);
  assert.equal(goingInLanded('feature', 'release', { defaultBranch: 'main', vsDefault: { feature: { status: 'merged' } } }), false, "main having it says nothing about another base");
  assert.equal(goingInLanded('feature', 'release', { defaultBranch: 'main', mergedInto: { feature: ['release'] } }), true);
  assert.equal(goingInLanded('feature', null, { defaultBranch: 'main' }), false);
  assert.equal(goingInLanded('feature', 'main'), false);
});

test("a PR known only from GitHub is still drawn after a failed refresh", () => {
  const c = (sha, ...parents) => ({ sha, parents, time: 0, author: 'x', subject: sha });
  const graph = layout({
    commits: [c('a'), c('b', 'a'), c('g1', 'b'), c('m2', 'b')],
    branches: [{ name: 'main', sha: 'm2' }, { name: 'other', sha: 'g1' }],
    remoteBranches: [],
    defaultBranch: 'main',
  });
  const pr = (number, branch) => ({ number, branch, base: 'main', title: `PR ${number}` });
  const good = (prs, at) => ({ github: 'acme/shop', prs, issues: [], fetchedAt: at, goodAt: at });
  let data = keepGoodOverview(null, good([pr(7, 'other')], 1000));
  const drawn = () => prLinks({ lines: graph.lines, prs: {}, githubPrs: knownGithubPrs(data) ?? [] }).map((l) => l.number);
  assert.deepEqual(drawn(), [7]);
  data = keepGoodOverview(data, { github: 'acme/shop', prs: [], issues: [], fetchedAt: 3000, goodAt: null, failedAt: 3000, error: 'gh timed out' });
  assert.deepEqual(drawn(), [7], 'still drawn while GitHub fails');
  assert.deepEqual(openPrList({ prs: {}, githubPrs: knownGithubPrs(data) }).map((p) => p.number), [7]);
  data = keepGoodOverview(data, good([], 4000));
  assert.deepEqual(drawn(), [], 'gone once GitHub answers without it');
});
