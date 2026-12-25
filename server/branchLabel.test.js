// Run with: npm test — checks how much room a branch's label takes in the picture, including the note under its name.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layout, prLinks, openPrList, textWidth, LABEL_DX, DX } from '../web/src/layout.js';
import {
  labelWidth, labelSubText, labelSubTexts, prClashOf, prClashText, prOffersClashFix,
  shortBranchName, shortBranchNames, shownBranchName, SHORT_NAME,
} from '../web/src/branchLabel.js';

const c = (sha, ...parents) => ({ sha, parents, time: 0, author: 'x', subject: sha });

const clash = { number: 12, status: 'conflict', against: 'origin/main' };
const baseState = (extra = {}) => ({
  defaultBranch: 'main',
  jobs: {},
  commitCounts: {},
  remoteBranches: [],
  remoteVsLocal: {},
  prVsBase: {},
  ...extra,
});

test('the note that a PR clashes counts towards the width of its branch\'s label', () => {
  const state = baseState({ prVsBase: { a: clash } });
  const note = prClashText(clash);
  assert.equal(note, 'PR #12 clashes with origin/main — click for details');
  assert.deepEqual(labelSubTexts('a', false, state), [note]);
  assert.equal(labelWidth('a', false, state), textWidth(note, 11.5));
  // Not for the first row, which an open PR's dashed line runs through: the note lies below that line.
  assert.equal(labelWidth('a', false, state, { nameRow: true }), textWidth('a', 13.5));
  // Badges keep off it too.
  assert.equal(labelSubText('a', false, state), note);
});

test('no note (and no extra room) when the PR still fits or there is none', () => {
  const fits = baseState({ prVsBase: { a: { ...clash, status: 'clean' } } });
  assert.equal(prClashOf('a', fits), null);
  assert.deepEqual(labelSubTexts('a', false, fits), []);
  assert.equal(labelWidth('a', false, fits), textWidth('a', 13.5));
  assert.equal(labelSubText('a', false, fits), null);
});

test('the clash note is left out when something else is shown under the name instead', () => {
  // While Claude works on the branch, "Claude working · …" is shown there instead (with room for its longest text).
  const running = baseState({ prVsBase: { a: clash }, jobs: { a: { status: 'running', activity: 'hi' } } });
  assert.equal(labelSubTexts('a', false, running).length, 1);
  assert.match(labelSubTexts('a', false, running)[0], /^Claude working · x{48}$/);
  // A branch here only behind GitHub's copy: the clash was of the older version here, so no note.
  const behind = baseState({
    prVsBase: { a: clash },
    remoteBranches: [{ name: 'origin/a', remote: 'origin', branch: 'a', sha: 'x' }],
    remoteVsLocal: { 'origin/a': { local: 'a', ahead: 1, behind: 0 } },
  });
  assert.equal(prClashOf('a', behind), null);
  assert.ok(!labelSubTexts('a', false, behind).some((t) => t.includes('clashes')));
});

test('a remote line with a clashing PR gets room for the wider of its two notes', () => {
  const state = baseState({ prVsBase: { 'origin/a': clash }, remoteVsLocal: {} });
  const texts = labelSubTexts('origin/a', true, state);
  assert.deepEqual(texts, ['only on GitHub', prClashText(clash)]);
  assert.equal(labelWidth('origin/a', true, state), textWidth(prClashText(clash), 11.5));
  assert.equal(labelSubText('origin/a', true, state), prClashText(clash));
});

test('no other line is placed on top of the "PR clashes" note under a branch name', () => {
  // main runs long; branch `a` ends early with a clashing PR; branch `b` starts a little after `a` ends.
  // `a`'s name is short, so without the note's room `b` would share its row and run right through the note.
  // (Commits in order, oldest first: their place in the list is their column in the picture.)
  const commits = [c('m0'), c('a1', 'm0'), c('m1', 'm0'), c('m2', 'm1'), c('m3', 'm2'), c('b1', 'm3'), c('m4', 'm3'), c('b2', 'b1'), c('b3', 'b2')];
  for (let i = 5; i <= 14; i++) commits.push(c(`m${i}`, `m${i - 1}`));
  const branches = [{ name: 'main', sha: 'm14' }, { name: 'a', sha: 'a1' }, { name: 'b', sha: 'b3' }];

  const place = (state) => {
    const g = layout({ commits, branches, defaultBranch: 'main', labelWidth: (name, { remote, nameRow }) => labelWidth(name, remote, state, { nameRow }) });
    return Object.fromEntries(g.lines.filter((l) => l.name).map((l) => [l.name, l]));
  };

  // Without a clash the two short branches share a row (so the case below really tests the note).
  const calm = place(baseState());
  assert.equal(calm.a.lane, calm.b.lane);

  // With the clash, `b` keeps off `a`'s row for as long as the note runs.
  const state = baseState({ prVsBase: { a: clash } });
  const lines = place(state);
  const noteEnd = lines.a.tip.x + LABEL_DX + textWidth(prClashText(clash), 11.5);
  const bStart = Math.min(...lines.b.points.map((p) => p.x));
  assert.ok(bStart < noteEnd, 'b starts while the note under a is still running');
  assert.notEqual(lines.a.lane, lines.b.lane, 'b is on another row than a and its note');
});

test('"Resolve with Claude" is replaced by a pointer to the PR only when the PR section offers the clash fix', () => {
  const gh = { repo: { github: 'o/r' } };
  const open = { a: { state: 'open' } };
  const withClash = baseState({ ...gh, prs: open, prVsBase: { a: clash } });
  assert.equal(prOffersClashFix('a', withClash), true);
  // No PR, closed or merged PR: keep the button.
  assert.equal(prOffersClashFix('a', baseState({ ...gh, prs: {}, prVsBase: { a: clash } })), false);
  assert.equal(prOffersClashFix('a', baseState({ ...gh, prs: { a: { state: 'closed' } }, prVsBase: { a: clash } })), false);
  assert.equal(prOffersClashFix('a', baseState({ ...gh, prs: { a: { state: 'merged' } }, prVsBase: { a: clash } })), false);
  // Not on GitHub, or the PR does not clash: keep the button.
  assert.equal(prOffersClashFix('a', baseState({ prs: open, prVsBase: { a: clash } })), false);
  assert.equal(prOffersClashFix('a', baseState({ ...gh, prs: open, prVsBase: { a: { ...clash, status: 'clean' } } })), false);
  // Only behind GitHub's copy: the PR shows no clash fix, so keep the button.
  const behind = baseState({
    ...gh, prs: open, prVsBase: { a: clash },
    remoteBranches: [{ name: 'origin/a', remote: 'origin', branch: 'a', sha: 'x' }],
    remoteVsLocal: { 'origin/a': { local: 'a', ahead: 1, behind: 0 } },
  });
  assert.equal(prOffersClashFix('a', behind), false);
});

test('long branch names are drawn shortened with "…", keeping their start', () => {
  // Short names stay as they are.
  assert.equal(shortBranchName('main'), 'main');
  assert.equal(shortBranchName('autopilot/2026-12-10'), 'autopilot/2026-12-10');
  assert.equal(shortBranchName('x'.repeat(SHORT_NAME)), 'x'.repeat(SHORT_NAME));
  // Suggestions keep "suggestion/" and the first words after it, cut between words.
  assert.equal(shortBranchName('suggestion/let-finished-branches-join-the-main'), 'suggestion/let-finished-branches…');
  assert.equal(shortBranchName('feature/shorten-long-branch-names-graph'), 'feature/shorten-long-branch…');
  // GitHub's copy (or a longer owner in front) still leaves the part after the last "/" readable.
  assert.equal(shortBranchName('origin/suggestion/let-finished-branches-join-the-main'), 'origin/suggestion/let-finished…');
  const owned = shortBranchName('someone-with-a-long-name/suggestion/let-finished-branches-join');
  assert.ok(owned.startsWith('someone-with-a-lon'), owned);
  assert.ok(owned.endsWith('/let-finished…'), owned);
  // A long name with no words to cut between is cut where it has to be.
  assert.equal(shortBranchName('a'.repeat(50)), `${'a'.repeat(SHORT_NAME - 1)}…`);
  // Every shortened name is about 30 characters, and never longer than the name.
  for (const n of ['suggestion/let-finished-branches-join-the-main', 'feature/catch-broken-react-hooks-automatically', 'fix/' + 'word-'.repeat(20)]) {
    const short = shortBranchName(n);
    assert.ok(short.endsWith('…') && short.length <= SHORT_NAME + 4 && short.length < n.length, short);
  }
});

test('two different branches never look the same after shortening', () => {
  const names = [
    'feature/shorten-long-branch-names-graph',
    'feature/shorten-long-branch-names-list',
    'feature/shorten-long-branch-labels',
    'suggestion/let-finished-branches-join-the-main',
    'origin/suggestion/let-finished-branches-join-the-main',
    'main',
  ];
  const shown = shortBranchNames(names);
  assert.equal(new Set(shown.values()).size, names.length, [...shown.values()].join(' | '));
  // The ones that would look alike are given more room (here, in full); the others are still shortened.
  assert.equal(shown.get('feature/shorten-long-branch-names-graph'), 'feature/shorten-long-branch-names-graph');
  assert.equal(shown.get('feature/shorten-long-branch-names-list'), 'feature/shorten-long-branch-names-list');
  assert.equal(shown.get('suggestion/let-finished-branches-join-the-main'), 'suggestion/let-finished-branches…');
  assert.equal(shown.get('main'), 'main');
  // The same, worked out from the branches the app is sent (here and on GitHub).
  const state = baseState({
    branches: names.filter((n) => !n.startsWith('origin/')).map((name) => ({ name, sha: 'x' })),
    remoteBranches: [{ name: 'origin/suggestion/let-finished-branches-join-the-main', remote: 'origin', branch: 'suggestion/let-finished-branches-join-the-main', sha: 'y' }],
  });
  for (const n of names) assert.equal(shownBranchName(n, state), shown.get(n));
});

test("a long name's label takes the room of its shortened name, so an open PR's dashed line turns sooner", () => {
  const name = 'suggestion/let-finished-branches-join-the-main';
  const state = baseState({ branches: [{ name: 'main', sha: 'm1' }, { name, sha: 'f3' }] });
  assert.equal(labelWidth(name, false, state, { nameRow: true }), textWidth('suggestion/let-finished-branches…', 13.5));
  assert.ok(labelWidth(name, false, state) < textWidth(name, 13.5));

  // main ends just past the branch's newest commit, so the dashed line runs on past the name first (see prRoute).
  const cs = [c('a'), c('b', 'a'), c('f1', 'b'), c('f2', 'f1'), c('f3', 'f2'), c('m1', 'b')];
  const prs = { [name]: { number: 3, base: 'main', state: 'open' } };
  const draw = (width) => {
    const g = layout({ commits: cs, branches: state.branches, defaultBranch: 'main', labelWidth: width, pullRequests: openPrList({ prs }) });
    const [link] = prLinks({ lines: g.lines, prs, labelWidth: width });
    return { g, link, branch: g.lines.find((l) => l.name === name) };
  };
  const short = draw((n, { remote, nameRow }) => labelWidth(n, remote, state, { nameRow }));
  const full = draw((n) => textWidth(n, 13.5)); // as before: the whole name
  // The dashed line still clears the drawn (shortened) name before it turns…
  const shownEnd = short.branch.tip.x + LABEL_DX + textWidth(shownBranchName(name, state), 13.5);
  assert.ok(short.link.to.x - DX >= shownEnd, 'the dashed line does not cross the name');
  // …and meets main further left than it did with the whole name, so main's dashed line is shorter.
  assert.ok(short.link.to.x < full.link.to.x, `${short.link.to.x} < ${full.link.to.x}`);
  assert.ok(short.g.width <= full.g.width);
});

test('a branch with an open PR has no "PR #N" after its name: the number is on its PR line, shown once', () => {
  const state = { defaultBranch: 'main', commitCounts: { feature: 1 }, openPrs: { own: [{ number: 6, branch: 'feature' }], forks: [] }, prs: { feature: { number: 6, state: 'open', base: 'main' } } };
  const without = { ...state, openPrs: { own: [], forks: [] }, prs: {} };
  assert.equal(labelWidth('feature', false, state, { nameRow: true }), labelWidth('feature', false, without, { nameRow: true }));
});
