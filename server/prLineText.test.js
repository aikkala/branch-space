// Run with: npm test — an open PR's dashed line that curves off its newest commit never runs behind the text by other
// branches' end-dots (main's "· 5 commits" above main, a status line on a row in between, the name of the branch it
// lands on): it goes the other way, past its own name, and lands past that text (see prRouteClear in layout.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layout, prLinks, prStubs, openPrList, labelTextBoxes, prRouteClear, prLinePath, DX } from '../web/src/layout.js';

const c = (sha, ...parents) => ({ sha, parents, time: 0, author: 'x', subject: sha });
/** Whether any point of the line lies inside one of the boxes. */
const behind = (points, boxes) => points.some((p) => boxes.some((b) => p.x > b.x0 && p.x < b.x1 && p.y > b.y0 && p.y < b.y1));

// main ends at m1; feature (above main) has two newer commits, so its PR line would curve off f2 onto main's row.
const cs = [c('a'), c('b', 'a'), c('m1', 'b'), c('f1', 'b'), c('f2', 'f1')];
const prs = { feature: { number: 3, base: 'main', state: 'open' } };
const draw = (mainWidth, shape = 'curve') => {
  const labelWidth = (n) => (n === 'main' ? mainWidth : 60);
  const g = layout({ commits: cs, branches: [{ name: 'main', sha: 'm1' }, { name: 'feature', sha: 'f2' }], defaultBranch: 'main', labelWidth, pullRequests: openPrList({ prs }), shape });
  const [l] = prLinks({ lines: g.lines, prs, labelWidth, shape });
  const line = (name) => g.lines.find((x) => x.name === name);
  return { g, l, labelWidth, main: line('main'), feature: line('feature') };
};

test("a PR line curving off its newest commit stays off main's notes above main", () => {
  // Just "main": the curve comes down past its end, clear of the name, and lands one column after f2 as before.
  const short = draw(40);
  assert.ok(short.feature.tip.y < short.main.tip.y, 'feature is drawn above main');
  assert.deepEqual(short.l.from, short.feature.head, 'curves off the newest commit');
  assert.deepEqual(short.l.to, { x: short.feature.head.x + DX, y: 0 });
  // "main · 5 commits" reaches right over where that curve comes down onto main's row.
  const { g, l, labelWidth, main, feature } = draw(130);
  const mainText = labelTextBoxes([main], { labelWidth });
  assert.ok(behind(prLinePath(feature.head, { x: feature.head.x + DX, y: 0 }).points, mainText), 'the plain curve would run behind main\'s notes');
  assert.deepEqual(l.from, feature.tip, 'so it runs on from the end-dot instead');
  assert.ok(!behind(l.points, mainText), "and nothing of it runs behind main's notes");
  assert.ok(l.to.x - DX >= feature.tip.x + 18 + 60, 'it bends only after its own name');
  assert.equal(l.to.y, main.tip.y);
  assert.deepEqual(l.landing, l.to, 'landing on a ring past main\'s end-dot');
  const [stub] = prStubs([l], g.lines);
  assert.equal(stub.to.x, l.to.x, "main's stub reaches the ring");
  assert.ok(g.width >= l.to.x, 'the picture is wide enough to show where it lands');
});

test('the check follows the theme\'s shape: no PR line runs behind main\'s notes in any theme', () => {
  for (const shape of ['curve', 'trace', 'pipe']) {
    const { l, labelWidth, main } = draw(130, shape);
    assert.ok(!behind(l.points, labelTextBoxes([main], { labelWidth })), shape);
  }
});

test('a PR line curving off its newest commit stays off the status line of a branch on a row in between', () => {
  // Hand-placed rows: main (row 0), mid one row up with "Claude working · …" under its short name, feature two rows up
  // with its newest commit just past main's end.
  const main = { name: 'main', lane: 0, head: { x: 128, y: 0 }, tip: { x: 163.2, y: 0 } };
  const mid = { name: 'mid', lane: 1, head: { x: 192, y: -78 }, tip: { x: 227.2, y: -78 } };
  const feature = { name: 'feature', lane: 3, head: { x: 256, y: -156 }, tip: { x: 291.2, y: -156 } };
  const lines = [main, mid, feature];
  const labelWidth = (n, { nameRow } = {}) => (n === 'mid' ? (nameRow ? 25 : 300) : 30);
  // Without the status line the curve passes mid's short name and lands one column after the newest commit.
  const plain = prLinks({ lines, prs, labelWidth: (n) => (n === 'mid' ? 25 : 30) })[0];
  assert.deepEqual([plain.from, plain.to], [feature.head, { x: feature.head.x + DX, y: 0 }]);
  // With it, the same curve would cross the status line, so the line runs on past its own name and lands past it.
  const subWidth = (n) => (n === 'mid' ? 300 : 0);
  const text = labelTextBoxes(lines, { labelWidth, subWidth, own: feature });
  assert.ok(behind(plain.points, text), 'the plain curve would run behind the status line');
  const [l] = prLinks({ lines, prs, labelWidth, subWidth });
  assert.deepEqual(l.from, feature.tip);
  assert.ok(!behind(l.points, text), 'nothing of it runs behind text on the rows it crosses');
  assert.ok(l.to.x > mid.tip.x + 18 + 300 - DX, 'it comes down past the status line');
  // Without subWidth the whole label's width stands in for the status line, wider than the name row: the same.
  assert.deepEqual(prLinks({ lines, prs, labelWidth })[0].to, l.to);
});

test('a PR line into a branch that ended before it lands past that branch\'s name, not on it, and its row is kept clear', () => {
  // feature's PR goes into zdev, which ended before feature's newest commit. `later` starts on main three columns after
  // feature's newest commit and shares feature's row while nothing needs it.
  const input = (zdevWidth) => ({
    commits: [c('a'), c('b', 'a'), c('d1', 'b'), c('f1', 'b'), c('m1', 'b'), c('m2', 'm1'), c('m3', 'm2'), c('l1', 'm3'), c('m4', 'm3')],
    branches: [{ name: 'main', sha: 'm4' }, { name: 'zdev', sha: 'd1' }, { name: 'feature', sha: 'f1' }, { name: 'later', sha: 'l1' }],
    defaultBranch: 'main',
    labelWidth: (n) => (n === 'zdev' ? zdevWidth : 40),
  });
  const prs9 = { feature: { number: 9, base: 'zdev', state: 'open' } };
  const lane = (g, name) => g.lines.find((l) => l.name === name).lane;
  // A short "zdev": the line curves off f1 and lands one column later, clear of the name; `later` keeps the row.
  const short = layout({ ...input(40), pullRequests: openPrList({ prs: prs9 }) });
  const s = prLinks({ lines: short.lines, prs: prs9, labelWidth: input(40).labelWidth })[0];
  assert.equal(s.from.x, short.nodes.get('f1').x);
  assert.equal(lane(short, 'later'), lane(short, 'feature'));
  // A long one: landing one column after f1 would put the ring (and the curve's end) on zdev's name.
  const g = layout({ ...input(200), pullRequests: openPrList({ prs: prs9 }) });
  const [l] = prLinks({ lines: g.lines, prs: prs9, labelWidth: input(200).labelWidth });
  const feature = g.lines.find((x) => x.name === 'feature');
  const zdev = g.lines.find((x) => x.name === 'zdev');
  assert.deepEqual(l.from, feature.tip);
  assert.ok(!behind(l.points, labelTextBoxes([zdev], { labelWidth: input(200).labelWidth })), "nothing of it runs behind zdev's name");
  assert.ok(l.landing.x > zdev.tip.x + 18 + 200, 'the ring is past the name');
  // It now runs along feature's row, so `later` moves off it rather than have the line run through it.
  assert.notEqual(lane(g, 'later'), lane(g, 'feature'));
  const later = g.lines.find((x) => x.name === 'later');
  assert.ok(later.points.every((p) => p.y !== feature.tip.y || p.x > l.to.x - DX), 'nothing else on its row before it bends');
});

test('prRouteClear: curves off when clear, else runs past the name and lands past the text', () => {
  const dstTip = { x: 163.2, y: 0 };
  const head = { x: 256, y: -78 };
  const tip = { x: 291.2, y: -78 };
  const nameEnd = tip.x + 18 + 60 + 10;
  const clear = prRouteClear({ head, tip, nameEnd, dstTip, boxes: [] });
  assert.deepEqual([clear.from, clear.to, clear.curvesOff, clear.detour], [head, { x: head.x + DX, y: 0 }, true, undefined]);
  // A box over where the curve comes down onto the row.
  const box = { x0: 170, x1: 320, y0: -31, y1: -9 };
  const r = prRouteClear({ head, tip, nameEnd, dstTip, boxes: [box] });
  assert.equal(r.detour, true);
  assert.deepEqual(r.from, tip);
  assert.ok(r.to.x >= nameEnd + DX);
  assert.ok(!behind(prLinePath(r.from, r.to).points, [box]));
  // Text that can't be got past within reach: it curves off as before rather than wander off.
  const wall = { x0: 0, x1: 1e6, y0: -50, y1: -30 };
  assert.equal(prRouteClear({ head, tip, nameEnd, dstTip, boxes: [wall] }).curvesOff, true);
  // A line that runs on past its name anyway is left alone when nothing is in the way of its bend...
  const runOn = { head: { x: 100, y: -78 }, tip: { x: 135, y: -78 }, nameEnd: 200, dstTip: { x: 300, y: 0 } };
  assert.equal(prRouteClear({ ...runOn, boxes: [{ x0: 130, x1: 220, y0: -31, y1: -9 }] }).detour, undefined);
  // ...and moved past text its bend would cross (the straight stretch is its own row, so only the bend counts).
  const crossed = prRouteClear({ ...runOn, boxes: [box] });
  assert.equal(crossed.detour, true);
  assert.ok(crossed.to.x > runOn.dstTip.x && crossed.landing.x === crossed.to.x, 'it lands on a ring past the target\'s end-dot');
  assert.ok(!behind(prLinePath(runOn.tip, crossed.to).points.filter((p) => p.x >= crossed.to.x - DX), [box]));
});

test('a PR line that runs on past its name and bends into its target stays off the notes of a row in between', () => {
  // Hand-placed rows: main (row 0), mid one row up with a status line under its short name, feature two rows up whose
  // line (its newest commit is not past main's end) runs on past its name and bends into main's end-dot: that bend
  // comes down through mid's status line.
  const main = { name: 'main', lane: 0, head: { x: 400, y: 0 }, tip: { x: 435.2, y: 0 } };
  const mid = { name: 'mid', lane: 1, head: { x: 250, y: -78 }, tip: { x: 285.2, y: -78 } };
  const feature = { name: 'feature', lane: 3, head: { x: 100, y: -156 }, tip: { x: 100, y: -156 } };
  const lines = [main, mid, feature];
  const labelWidth = (n, { nameRow } = {}) => (n === 'mid' ? (nameRow ? 25 : 300) : 30);
  const subWidth = (n) => (n === 'mid' ? 300 : 0);
  const text = labelTextBoxes(lines, { labelWidth, subWidth, own: feature });
  const before = prLinks({ lines, prs, labelWidth: (n) => (n === 'mid' ? 25 : 30) })[0];
  assert.equal(before.landing, null, 'without the status line it bends into main\'s end-dot');
  assert.ok(behind(before.points, text), 'that bend would run behind the status line');
  const [l] = prLinks({ lines, prs, labelWidth, subWidth });
  assert.ok(!behind(l.points, text), 'nothing of it runs behind text on the rows it crosses');
  assert.ok(l.to.x > main.tip.x, 'it lands on a ring past main\'s end-dot');
  assert.deepEqual(l.landing, l.to);
  assert.deepEqual(l.from, feature.tip);
});

test('layout lets a run-on PR line land past the text of a row in between, and shows it', () => {
  // main (row 0), mid (row 1) with a long status line under its name, feature (row 3) whose line runs on past its name
  // and would bend into main's end-dot through mid's status line (rows pinned with `lanes`).
  const commits = [c('a'), c('b', 'a'), c('p1', 'b'), c('f1', 'b'), c('p2', 'p1'), c('p3', 'p2'), c('m1', 'b'), c('m2', 'm1'), c('m3', 'm2')];
  const branches = [{ name: 'main', sha: 'm3' }, { name: 'mid', sha: 'p3' }, { name: 'feature', sha: 'f1' }];
  const input = { commits, branches, defaultBranch: 'main', lanes: { 'b:mid': 1, 'b:feature': 3 }, pullRequests: openPrList({ prs }) };
  const labelWidth = (n, { nameRow } = {}) => (n === 'mid' ? (nameRow ? 25 : 400) : 30);
  const subWidth = (n) => (n === 'mid' ? 400 : 0);
  // Without the status line it bends into main's end-dot.
  const plainWidth = (n) => (n === 'mid' ? 25 : 30);
  const plain = layout({ ...input, labelWidth: plainWidth });
  const p = prLinks({ lines: plain.lines, prs, labelWidth: plainWidth })[0];
  assert.equal(p.landing, null);
  const g = layout({ ...input, labelWidth, subWidth });
  const [l] = prLinks({ lines: g.lines, prs, labelWidth, subWidth });
  const feature = g.lines.find((x) => x.name === 'feature');
  const text = labelTextBoxes(g.lines.filter((x) => x.name), { labelWidth, subWidth, own: feature });
  assert.ok(behind(prLinks({ lines: g.lines, prs, labelWidth: plainWidth })[0].points, text), 'the plain bend would cross mid\'s status line');
  assert.ok(!behind(l.points, text), 'the line as drawn is clear of every row\'s text');
  assert.ok(l.landing && l.landing.x > p.to.x, 'it lands on a ring past main\'s end-dot');
  assert.ok(g.width >= l.to.x, 'the picture is wide enough to show where it lands');
});
