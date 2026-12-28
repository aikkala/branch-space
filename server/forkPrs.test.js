// Run with: npm test — checks the rows for open PRs from someone else's fork of the project, and the one dashed line
// (with one "PR #N → main" label) that every open PR gets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { forkPrText, forkLabelWidth, forkTitleMax, shownForkPrs, forkName, loadShowForkPrs } from '../web/src/forkPrs.js';
import { layout, prLinks, openPrList, DX, LABEL_DX, labelOffsetY } from '../web/src/layout.js';
import { prBadgeText, placePrBadges, pictureObstacles } from '../web/src/prBadges.js';

const pr = { number: 12, title: 'Faster search', owner: 'alice', author: 'alice', base: 'main', from: 'b', sha: 'x', url: 'u' };

test("a PR's row reads \"alice's fork · <title>\", with its number left to its dashed line", () => {
  const text = forkPrText(pr);
  assert.equal(text.label, "alice's fork · Faster search");
  assert.doesNotMatch(text.label, /#12/, 'the number is on the PR line, so it is shown once');
  assert.equal(text.tag, undefined, 'the label already says whose fork, so there is no extra tag');
  assert.equal(forkName({}), "someone's fork");
  const { title } = forkPrText(pr, { defaultBranch: 'main' });
  assert.match(title, /alice suggested this change \(PR #12: Faster search\)/);
  assert.match(title, /leaves main/);
  assert.match(title, /from their own fork of the project on GitHub/); // GitHub's own term, not "copy"
  assert.doesNotMatch(`${text.label} ${title}`, /\bcop(y|ies)\b/i);
  // Without a title the number stands in, so the label still says which PR.
  assert.equal(forkPrText({ ...pr, title: '' }).label, "alice's fork · PR #12");
});

test('long titles are shortened to fit the screen, fewer characters on a phone, and whole in the hover text', () => {
  const long = { ...pr, title: 'Greet people in more languages, with a long title to see how it wraps' };
  const wide = forkPrText(long, { maxTitle: forkTitleMax(false) });
  const phone = forkPrText(long, { maxTitle: forkTitleMax(true) });
  assert.ok(forkTitleMax(true) < forkTitleMax(false));
  assert.ok(phone.label.endsWith('…') && wide.label.endsWith('…'));
  assert.ok(phone.label.length < wide.label.length);
  assert.ok(phone.label.length <= "alice's fork · ".length + forkTitleMax(true));
  assert.ok(phone.title.includes(long.title), 'the whole title is in the hover text');
  assert.ok(forkLabelWidth(long, { maxTitle: forkTitleMax(true) }) < forkLabelWidth(long, { maxTitle: forkTitleMax(false) }));
});

test('a row is no wider than its label (no tag under it)', () => {
  const { label } = forkPrText({ ...pr, title: '' });
  assert.ok(forkLabelWidth({ ...pr, title: '' }) <= label.length * 13.5 * 0.58 + 0.001);
});

test('"Hide all PR lines" hides the rows too, as does their own switch or hiding one line', () => {
  const forks = [pr, { ...pr, number: 13 }];
  assert.deepEqual(shownForkPrs(forks).map((p) => p.number), [12, 13]);
  assert.deepEqual(shownForkPrs(forks, { showPrLines: false }), [], 'all PR lines off: no rows either');
  assert.deepEqual(shownForkPrs(forks, { showForkPrs: false }), []);
  assert.deepEqual(shownForkPrs(forks, { hidden: new Set(['#12']) }).map((p) => p.number), [13]);
  assert.deepEqual(shownForkPrs(forks, { hidden: ['feature→main'] }).map((p) => p.number), [12, 13]);
  assert.deepEqual(shownForkPrs(null), []);
  assert.equal(loadShowForkPrs(), true);
});

// A small project: main a → b → m1 → m2, and two branches of its own.
const c = (sha, time, ...parents) => ({ sha, parents, time, author: 'x', subject: sha });
const commits = [c('a', 10, ), c('b', 20, 'a'), c('f1', 25, 'b'), c('m1', 30, 'b'), c('g1', 35, 'm1'), c('m2', 40, 'm1')];
const branches = [{ name: 'main', sha: 'm2' }, { name: 'feature', sha: 'f1' }, { name: 'other', sha: 'g1' }];
const draw = (forkPrs, more = {}) => layout({ commits, branches, defaultBranch: 'main', forkPrs, forkLabelWidth: () => 120, ...more });

test('each PR gets a row of its own below every other line, starting at the commit its work started from', () => {
  const g = draw([{ ...pr, from: 'b', headTime: 32 }, { ...pr, number: 13, from: 'm1', headTime: 99 }]);
  assert.equal(g.forkLines.length, 2);
  const [one, two] = g.forkLines;
  const lowest = Math.max(...g.lines.map((l) => l.tip?.y ?? 0));
  assert.ok(one.tip.y > lowest && two.tip.y > one.tip.y, 'below all the branches, one row each');
  assert.equal(new Set(g.forkLines.map((f) => f.lane)).size, 2);
  // It leaves the main line at the commit its work started from, and runs left to right.
  assert.deepEqual([one.start.x, one.start.y], [g.nodes.get('b').x, g.nodes.get('b').y]);
  assert.deepEqual([two.start.x, two.start.y], [g.nodes.get('m1').x, g.nodes.get('m1').y]);
  assert.ok(one.tip.x > one.start.x && two.tip.x > two.start.x);
  // Its end lies where its newest commit falls among the others: after m1 (30), before g1 (35); after everything.
  assert.ok(one.tip.x > g.nodes.get('m1').x && one.tip.x < g.nodes.get('g1').x);
  assert.ok(two.tip.x > g.nodes.get('m2').x);
  assert.ok(g.maxY >= two.tip.y, 'the picture is tall enough');
  assert.ok(g.width >= one.reach && g.width >= two.reach, 'and wide enough for their PR lines');
});

test("a PR whose starting commit isn't here starts at main's newest commit; one folded away comes in from the past", () => {
  const g = draw([{ ...pr, from: 'unknown', headTime: null }]);
  const [f] = g.forkLines;
  assert.deepEqual([f.start.x, f.start.y], [g.nodes.get('m2').x, 0]);
  assert.ok(f.tip.x >= f.start.x + DX, 'at least a column long');
  const many = [...commits];
  for (let i = 0; i < 10; i++) many.push(c(`n${i}`, 50 + i, i ? `n${i - 1}` : 'm2'));
  const folded = layout({ commits: many, branches: [{ name: 'main', sha: 'n9' }], defaultBranch: 'main', recent: 4, forkPrs: [{ ...pr, from: 'a', headTime: 100 }] });
  assert.equal(folded.forkLines[0].cut, true);
  assert.ok(folded.forkLines[0].start.x < 0, 'it drifts in from the faded past like other lines');
});

test("a PR's row label never sits on another branch: nothing else is drawn on its row", () => {
  const g = draw([pr, { ...pr, number: 13 }, { ...pr, number: 14 }]);
  for (const f of g.forkLines) {
    const y = f.tip.y + labelOffsetY(f.lane);
    for (const l of g.lines) assert.ok(Math.abs((l.tip?.y ?? 0) - f.tip.y) >= 78, `${l.name} is on another row`);
    for (const n of g.nodes.values()) assert.ok(n.y < y - 30, 'no commit near its label');
  }
});

test("several PRs' dashed lines nest: each lower row's line goes up right of the rows above, past their labels", () => {
  const g = draw([{ ...pr, from: 'm1', headTime: 99 }, { ...pr, number: 13, from: 'b', headTime: 21 }, { ...pr, number: 14, from: 'a', headTime: 11 }]);
  const links = prLinks({ lines: g.lines, forkLines: g.forkLines, defaultBranch: 'main' });
  for (let i = 1; i < links.length; i++) {
    for (let j = 0; j < i; j++) {
      const above = g.forkLines[j];
      assert.ok(links[i].to.x > links[j].to.x, 'lands further right');
      assert.ok(links[i].to.x > above.tip.x + LABEL_DX + above.labelWidth, "clear of the label of the row above");
    }
  }
});

test('many PRs from other forks stay quick to lay out', () => {
  const big = [];
  for (let i = 0; i < 400; i++) big.push(c(`c${i}`, i, ...(i ? [`c${i - 1}`] : [])));
  const forks = Array.from({ length: 200 }, (_, i) => ({ ...pr, number: 100 + i, from: `c${i}`, headTime: i + 50 }));
  const t0 = performance.now();
  const g = layout({ commits: big, branches: [{ name: 'main', sha: 'c399' }], defaultBranch: 'main', forkPrs: forks });
  const links = prLinks({ lines: g.lines, forkLines: g.forkLines, defaultBranch: 'main' });
  const places = placePrBadges(links, pictureObstacles({ lines: g.lines, nodes: g.nodes, forkLines: g.forkLines, links, nameWidth: () => 60 }));
  assert.equal(g.forkLines.length, 200);
  assert.equal(links.length, 200);
  assert.equal(places.size, 200);
  // (About 30 ms on a laptop; the limit leaves room for a slow test machine.)
  assert.ok(performance.now() - t0 < 400, `took ${Math.round(performance.now() - t0)} ms`);
});

test("a PR's dashed line runs from its row's end into the main line, with one \"PR #12 → main\" label", () => {
  const g = draw([{ ...pr, from: 'b', headTime: 32 }]);
  const links = prLinks({ lines: g.lines, forkLines: g.forkLines, defaultBranch: 'main', githubPrs: [{ number: 12, mergeable: 'CONFLICTING', headSha: 'x', fromFork: true }] });
  assert.equal(links.length, 1);
  const [l] = links;
  const [f] = g.forkLines;
  assert.equal(l.key, 'fork:#12');
  assert.equal(l.fork, true);
  assert.equal(l.line, null);
  assert.deepEqual(l.from, f.tip);
  assert.equal(l.to.y, 0, "it goes into the main line's row");
  assert.ok(l.to.x >= f.tip.x + LABEL_DX + f.labelWidth + DX, 'past its label');
  assert.deepEqual(l.landing, l.to);
  assert.equal(f.prFrom, f.tip, "its row ends left of main's end, so it runs on from the end-dot past its label");
  assert.equal(l.arrow, undefined, 'no arrowhead');
  assert.equal(l.conflict, true, "GitHub's answer for that PR counts");
  assert.equal(prBadgeText(l), 'PR #12 → main · clashes');
  // Each PR line, its own branch's too, has exactly one label.
  const own = prLinks({ lines: g.lines, prs: { feature: { number: 6, base: 'main', state: 'open' } } });
  assert.equal(prBadgeText(own[0]), 'PR #6 → main');
  // Badges keep off the fork rows' labels.
  const obstacles = pictureObstacles({ lines: g.lines, forkLines: g.forkLines, nameWidth: () => 60 });
  const place = placePrBadges(links, obstacles).get(l).badge;
  const label = { x0: f.tip.x + LABEL_DX, x1: f.tip.x + LABEL_DX + f.labelWidth, y0: f.tip.y - 8, y1: f.tip.y + 26 };
  assert.ok(!(place.x > label.x0 && place.x < label.x1 && place.y > label.y0 && place.y < label.y1));
});

test('with no PRs from other forks nothing changes, and PRs from them never get a line of their own branch name', () => {
  const plain = layout({ commits, branches, defaultBranch: 'main' });
  const none = draw([]);
  assert.deepEqual(none.forkLines, []);
  assert.deepEqual(none.lines.map((l) => [l.name, l.lane]), plain.lines.map((l) => [l.name, l.lane]));
  assert.deepEqual(openPrList({ githubPrs: [{ number: 12, branch: 'faster-search', base: 'main', fromFork: true }] }), []);
});

test("a fork row reaching past main's end curves off just before its end-dot, like a branch; a row under it nests round it", () => {
  // main ends early (m1); another branch has newer commits, and the PR's newest commit is newer still.
  const cs = [c('a', 10), c('b', 20, 'a'), c('m1', 30, 'b'), c('g1', 35, 'b'), c('g2', 40, 'g1'), c('g3', 45, 'g2')];
  const g = layout({
    commits: cs, branches: [{ name: 'main', sha: 'm1' }, { name: 'other', sha: 'g3' }], defaultBranch: 'main',
    forkPrs: [{ ...pr, from: 'm1', headTime: 50 }, { ...pr, number: 13, from: 'm1', headTime: 50 }], forkLabelWidth: () => 120,
  });
  const main = g.lines.find((l) => l.name === 'main');
  const [one, two] = g.forkLines;
  const links = prLinks({ lines: g.lines, forkLines: g.forkLines, defaultBranch: 'main' });
  const [l1, l2] = links;
  // The first row: off where its newest commit would be, a little before the end-dot, landing a column later on a ring.
  assert.deepEqual(l1.from, { x: one.tip.x - 0.55 * DX, y: one.tip.y });
  assert.ok(l1.from.x > main.tip.x);
  assert.deepEqual(l1.to, { x: l1.from.x + DX, y: main.tip.y });
  assert.deepEqual(l1.landing, l1.to);
  assert.equal(one.reach, l1.to.x);
  assert.ok(l1.to.x < one.tip.x + LABEL_DX + one.labelWidth, 'no long stretch past its label');
  // The second row's curve would rise through the first row's label, so it runs on past both labels instead.
  assert.deepEqual(l2.from, two.tip);
  assert.ok(l2.to.x > one.tip.x + LABEL_DX + one.labelWidth && l2.to.x > l1.to.x);
  assert.ok(g.width >= l1.to.x && g.width >= l2.to.x);
});

test("a fork row's line doesn't curve up through the label of a branch row between it and main", () => {
  // `zlow` sits on the row below main, and its label is right where the fork row's curve would rise past it.
  const cs = [c('a', 10), c('b', 20, 'a'), c('m1', 30, 'b'), c('g1', 35, 'b'), c('g2', 40, 'g1'), c('g3', 45, 'g2'), c('h1', 47, 'b')];
  const g = layout({
    commits: cs, branches: [{ name: 'main', sha: 'm1' }, { name: 'other', sha: 'g3' }, { name: 'zlow', sha: 'h1' }], defaultBranch: 'main',
    forkPrs: [{ ...pr, from: 'm1', headTime: 50 }], forkLabelWidth: () => 120, labelWidth: () => 100,
  });
  const low = g.lines.find((l) => l.name === 'zlow');
  const [f] = g.forkLines;
  assert.ok(low.tip.y > 0 && low.tip.y < f.tip.y, 'zlow is between main and the fork row');
  const [l] = prLinks({ lines: g.lines, forkLines: g.forkLines, defaultBranch: 'main' });
  assert.deepEqual(l.from, f.tip, 'it runs on from the end-dot instead');
  assert.ok(l.to.x > f.tip.x + LABEL_DX + f.labelWidth);
});
