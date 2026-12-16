// Run with: npm test — a "collecting" branch (one that feature branches are merged into, and that is later merged into
// main, like an autopilot round, release/2.0 or version/1.4) is the trunk its features hang off, never the other way
// round. Merge commits say who was merged into whom; guesses only fill in where git kept no trail.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layout, claimOrder } from '../web/src/layout.js';

const c = (sha, parents = [], subject = sha) => ({ sha, parents, time: 0, author: 'x', subject });
const mergeMsg = (from, into) => (into === 'main' ? `Merge branch '${from}'` : `Merge branch '${from}' into ${into}`);
/** A merge commit made the way Repo.merge (and git itself) makes one. */
const merge = (sha, into, from, intoName, fromName) => c(sha, [into, from], mergeMsg(fromName, intoName));

/** Which commits each named line owns, and the commit (and line) each one forks from. */
function drawn(g) {
  const out = {};
  for (const l of g.lines.filter((x) => x.name)) {
    const own = [...g.nodes.values()].filter((n) => n.chain === l.id).map((n) => n.commit.sha);
    const first = l.points[0];
    const forked = first && first.commit && !own.includes(first.commit.sha) ? first : null;
    out[l.name] = { own, fork: forked?.commit.sha ?? null, from: forked?.branch ?? null };
  }
  return out;
}

/** Checks that every line in `want` is drawn as said: { name: { own, fork, from } }. */
function expectDrawn(g, want, label = '') {
  const got = drawn(g);
  for (const [name, w] of Object.entries(want)) {
    assert.ok(got[name], `${label}${name} is drawn`);
    assert.deepEqual(got[name], w, `${label}${name}`);
  }
}

// ---- 1. The minimal example ----------------------------------------------------------------------------------------
// main: 1-2-3 · a and f made at 3 · f gets f1, merged into a as a1 (3, f1) · g made at a1, gets g1, merged as a2 (a1, g1).

const mainCommits = [c('1'), c('2', ['1']), c('3', ['2'])];

function minimal({ messages = true } = {}) {
  const m = (sha, into, from, fromName) => (messages ? merge(sha, into, from, 'a', fromName) : c(sha, [into, from], `Merge pull request #${sha} from someone/${fromName}`));
  return [...mainCommits, c('f1', ['3']), m('a1', '3', 'f1', 'f'), c('g1', ['a1']), m('a2', 'a1', 'g1', 'g')];
}

test('minimal example: the collecting branch owns its merges, features fork off it, at every moment', () => {
  const all = minimal();
  const upTo = (sha) => all.slice(0, all.findIndex((x) => x.sha === sha) + 1);

  // a and f just made at 3: neither has commits of its own, both start from main's 3, nothing breaks.
  let g = layout({ commits: upTo('3'), branches: [{ name: 'main', sha: '3' }, { name: 'a', sha: '3' }, { name: 'f', sha: '3' }], defaultBranch: 'main' });
  expectDrawn(g, {
    main: { own: ['1', '2', '3'], fork: null, from: null },
    a: { own: [], fork: '3', from: 'main' },
    f: { own: [], fork: '3', from: 'main' },
  }, 'just made: ');

  // f has f1, a has nothing yet.
  g = layout({ commits: upTo('f1'), branches: [{ name: 'main', sha: '3' }, { name: 'a', sha: '3' }, { name: 'f', sha: 'f1' }], defaultBranch: 'main' });
  expectDrawn(g, { a: { own: [], fork: '3', from: 'main' }, f: { own: ['f1'], fork: '3', from: 'main' } }, 'f1 made: ');

  // f merged into a; g just made at a1 with nothing of its own: it starts from a's newest commit.
  g = layout({ commits: upTo('a1'), branches: [{ name: 'main', sha: '3' }, { name: 'a', sha: 'a1' }, { name: 'f', sha: 'f1' }, { name: 'g', sha: 'a1' }], defaultBranch: 'main' });
  expectDrawn(g, {
    a: { own: ['a1'], fork: '3', from: 'main' },
    f: { own: ['f1'], fork: '3', from: 'main' },
    g: { own: [], fork: 'a1', from: 'a' },
  }, 'g made: ');

  // g has g1, not merged yet: it forks off a at a1 (and a, whose newest commit is older, keeps a1).
  g = layout({ commits: upTo('g1'), branches: [{ name: 'main', sha: '3' }, { name: 'a', sha: 'a1' }, { name: 'f', sha: 'f1' }, { name: 'g', sha: 'g1' }], defaultBranch: 'main' });
  expectDrawn(g, { a: { own: ['a1'], fork: '3', from: 'main' }, g: { own: ['g1'], fork: 'a1', from: 'a' } }, 'g1 made: ');

  // g merged into a as a2. Before the fix g claimed a1 (its newest commit is older than a's) and a grew out of g.
  for (const messages of [true, false]) {
    g = layout({ commits: minimal({ messages }), branches: [{ name: 'main', sha: '3' }, { name: 'a', sha: 'a2' }, { name: 'f', sha: 'f1' }, { name: 'g', sha: 'g1' }], defaultBranch: 'main' });
    expectDrawn(g, {
      main: { own: ['1', '2', '3'], fork: null, from: null },
      a: { own: ['a1', 'a2'], fork: '3', from: 'main' },
      f: { own: ['f1'], fork: '3', from: 'main' },
      g: { own: ['g1'], fork: 'a1', from: 'a' },
    }, `merged (${messages ? 'git' : 'GitHub'} messages): `);
    // The merge lines come from the features into a's line.
    const into = g.merges.map((m) => [m.from.commit.sha, m.to.commit.sha, m.branch]);
    assert.deepEqual(into, [['f1', 'a1', 'a'], ['g1', 'a2', 'a']]);
  }
});

test('minimal example after a is merged into main: main stays the trunk, a splits off and rejoins it, features hang off a', () => {
  const commits = [...minimal(), merge('M', '3', 'a2', 'main', 'a')];
  const g = layout({ commits, branches: [{ name: 'main', sha: 'M' }, { name: 'a', sha: 'a2' }, { name: 'f', sha: 'f1' }, { name: 'g', sha: 'g1' }], defaultBranch: 'main' });
  expectDrawn(g, {
    main: { own: ['1', '2', '3', 'M'], fork: null, from: null },
    a: { own: ['a1', 'a2'], fork: '3', from: 'main' },
    f: { own: ['f1'], fork: '3', from: 'main' },
    g: { own: ['g1'], fork: 'a1', from: 'a' },
  });
  assert.ok(g.merges.some((m) => m.from.commit.sha === 'a2' && m.to.commit.sha === 'M' && m.branch === 'main'), 'a rejoins main at M');
  assert.equal(g.lines.find((l) => l.name === 'main').lane, 0);

  // The same once the feature branches are removed: their commits stay off a's line.
  const h = layout({ commits, branches: [{ name: 'main', sha: 'M' }, { name: 'a', sha: 'a2' }], defaultBranch: 'main' });
  expectDrawn(h, { main: { own: ['1', '2', '3', 'M'], fork: null, from: null }, a: { own: ['a1', 'a2'], fork: '3', from: 'main' } });
});

// ---- 2. and 3. A whole round: the real 2026-12-16 autopilot history, and the same shape made by hand ----------------

/**
 * The autopilot round of 2026-12-16 (from `git log --graph`), with the collecting branch called `into` and the four
 * features and the just-started fifth named by `names`. Each feature started from the collecting branch's newest commit
 * at the time and was merged back with a merge commit; `fresh` sits on the collecting branch's newest commit.
 */
function round(into, names, { mergedIntoMain = false, fifthMerged = false } = {}) {
  const [log, terminal, refresh, fit, fresh] = names;
  const commits = [
    c('a9e3611', ['e850665'], 'Say job, not command'), // e850665 is before the drawn history
    c('72f0e4c', ['a9e3611'], 'Update Code Space fingerprints'),
    c('15f059a', ['72f0e4c'], 'Update main'),
    c('7025ff3', ['15f059a'], 'Add a Log | Terminal switch to every job'),
    merge('28f0251', '15f059a', '7025ff3', into, log),
    c('f05b3c8', ['28f0251'], 'Open a terminal in the Console'),
    c('00afc04', ['f05b3c8'], 'Name a new job'),
    merge('90562ca', '28f0251', '00afc04', into, terminal),
    c('79aafd4', ['90562ca'], 'Refresh the descriptions'),
    merge('7dd5963', '90562ca', '79aafd4', into, refresh),
    c('b5944a1', ['7dd5963'], "Show a waiting job's command first"),
    merge('6f6d620', '7dd5963', 'b5944a1', into, fit),
  ];
  let tip = '6f6d620';
  if (fifthMerged) {
    commits.push(c('76c1ff5', ['6f6d620'], 'Let people rename Console tabs'), merge('ee743fc', '6f6d620', '76c1ff5', into, fresh));
    tip = 'ee743fc';
  }
  const branches = [
    { name: 'main', sha: '15f059a' },
    { name: into, sha: tip },
    { name: log, sha: '7025ff3' },
    { name: terminal, sha: '00afc04' },
    { name: refresh, sha: '79aafd4' },
    { name: fit, sha: 'b5944a1' },
    { name: fresh, sha: fifthMerged ? '76c1ff5' : '6f6d620' },
  ];
  if (mergedIntoMain) {
    commits.push(merge('6e3c3fc', '15f059a', tip, 'main', into));
    branches[0].sha = '6e3c3fc';
  }
  return { commits, branches };
}

/** How a round is expected to be drawn: the collecting branch the trunk off main, each feature off it. */
function expectRound(g, into, names, { mergedIntoMain = false, fifthMerged = false } = {}, label = '') {
  const [log, terminal, refresh, fit, fresh] = names;
  expectDrawn(g, {
    main: { own: ['a9e3611', '72f0e4c', '15f059a', ...(mergedIntoMain ? ['6e3c3fc'] : [])], fork: null, from: null },
    [into]: { own: ['28f0251', '90562ca', '7dd5963', '6f6d620', ...(fifthMerged ? ['ee743fc'] : [])], fork: '15f059a', from: 'main' },
    [log]: { own: ['7025ff3'], fork: '15f059a', from: 'main' },
    [terminal]: { own: ['f05b3c8', '00afc04'], fork: '28f0251', from: into },
    [refresh]: { own: ['79aafd4'], fork: '90562ca', from: into },
    [fit]: { own: ['b5944a1'], fork: '7dd5963', from: into },
    [fresh]: fifthMerged ? { own: ['76c1ff5'], fork: '6f6d620', from: into } : { own: [], fork: '6f6d620', from: into },
  }, label);
  for (const m of g.merges.filter((x) => x.branch === into)) assert.equal(drawn(g)[into].own.includes(m.to.commit.sha), true);
  if (mergedIntoMain) {
    const tip = fifthMerged ? 'ee743fc' : '6f6d620';
    assert.ok(g.merges.some((m) => m.from.commit.sha === tip && m.to.commit.sha === '6e3c3fc' && m.branch === 'main'), `${label}the collecting branch rejoins main`);
  }
}

const AUTOPILOT = ['feature/log-terminal-view-switch-jobs', 'feature/open-terminal-shell-make-job', 'feature/refresh-two-out-date-code', 'feature/fit-waiting-job-s-console', 'feature/rename-console-tabs-from-page'];
// Hand-made: every feature name sorts before the collecting branch's, so names can't hide a wrong order.
const BY_HAND = ['add-log', 'add-terminal', 'docs-refresh', 'fit-console', 'brand-new'];

const shapes = [
  ['autopilot round (2026-12-16)', 'autopilot/2026-12-16', AUTOPILOT],
  ['hand-made version/1.4', 'version/1.4', BY_HAND],
  ['hand-made release/2.0', 'release/2.0', BY_HAND],
];

for (const [title, into, names] of shapes) {
  test(`${title}: the collecting branch is the trunk, each feature splits off it, the new branch starts at its tip`, () => {
    for (const opts of [{}, { fifthMerged: true }]) {
      const { commits, branches } = round(into, names, opts);
      expectRound(layout({ commits, branches, defaultBranch: 'main' }), into, names, opts, `${JSON.stringify(opts)}: `);
      // Whatever order git lists the branches in.
      expectRound(layout({ commits, branches: [...branches].reverse(), defaultBranch: 'main' }), into, names, opts, 'reversed: ');
    }
  });

  test(`${title}, after it is merged into main: main stays the trunk, the collecting branch splits off and rejoins it`, () => {
    for (const opts of [{ mergedIntoMain: true }, { mergedIntoMain: true, fifthMerged: true }]) {
      const { commits, branches } = round(into, names, opts);
      const g = layout({ commits, branches, defaultBranch: 'main' });
      expectRound(g, into, names, opts, `${JSON.stringify(opts)}: `);
      assert.equal(g.lines.find((l) => l.name === 'main').lane, 0);
    }
  });
}

test('a new branch left on an older newest commit of the collecting branch still starts from it', () => {
  // brand-new was made at 6f6d620; since then another feature went into version/1.4. Its line is part of the collecting
  // branch's, and the merges there say they were made on version/1.4, so version/1.4 keeps them.
  const { commits, branches } = round('version/1.4', BY_HAND);
  commits.push(c('x1', ['6f6d620'], 'Another change'), merge('m5', '6f6d620', 'x1', 'version/1.4', 'another'));
  branches.find((b) => b.name === 'version/1.4').sha = 'm5';
  const g = layout({ commits, branches, defaultBranch: 'main' });
  expectDrawn(g, {
    'version/1.4': { own: ['28f0251', '90562ca', '7dd5963', '6f6d620', 'm5'], fork: '15f059a', from: 'main' },
    'brand-new': { own: [], fork: '6f6d620', from: 'version/1.4' },
  });
});

test('features merged with GitHub-style messages (no "into …") still hang off the collecting branch', () => {
  const { commits, branches } = round('version/1.4', BY_HAND, { fifthMerged: true });
  for (const x of commits) if (x.parents.length > 1) x.subject = `Merge pull request #1 from someone/${x.sha}`;
  expectRound(layout({ commits, branches, defaultBranch: 'main' }), 'version/1.4', BY_HAND, { fifthMerged: true });
});

test("issue 26 still holds: with no merge between them, the line whose newest commit is older owns the shared one", () => {
  // trimmed: a1 (merged into main) · saved: s1 on top of a1. No merge joins the two, so the fallback decides.
  const commits = [c('base'), c('a1', ['base']), merge('m', 'base', 'a1', 'main', 'trimmed-video'), c('s1', ['a1'])];
  const g = layout({ commits, branches: [{ name: 'main', sha: 'm' }, { name: 'saved/2026-12-13', sha: 's1' }, { name: 'trimmed-video', sha: 'a1' }], defaultBranch: 'main' });
  expectDrawn(g, {
    'trimmed-video': { own: ['a1'], fork: 'base', from: 'main' },
    'saved/2026-12-13': { own: ['s1'], fork: 'a1', from: 'trimmed-video' },
  });
});

test('claimOrder: merges pointing both ways fall back to the guessing order, without looping', () => {
  // w and x both started at s0. x merged w into itself (catching up), then w merged x: each says the other was merged in.
  const commits = [c('s0'), c('w1', ['s0']), c('x1', ['s0']), c('x2', ['x1', 'w1'], 'Merge'), c('w2', ['w1', 'x2'], 'Merge')];
  const bySha = new Map(commits.map((x) => [x.sha, x]));
  const w = { b: { name: 'w' }, run: new Set(['w2', 'w1', 's0']), start: 0 };
  const x = { b: { name: 'x' }, run: new Set(['x2', 'x1', 's0']), start: 0 };
  assert.deepEqual(claimOrder([w, x], bySha), [w, x]);
  assert.deepEqual(claimOrder([x, w], bySha), [x, w]);
  // One way only: the line that took the other in goes first, whatever the guessing order said.
  bySha.set('x2', c('x2', ['x1']));
  assert.deepEqual(claimOrder([x, w], bySha), [w, x]);
});

// ---- 4. A just-made branch on the collecting branch's newest commit, merges from GitHub's website ------------------
// Nothing in the commits tells the two apart (no "into …"), so where each branch was first made (`started`, from git's
// record of branch moves) does.

function githubRound() {
  const { commits, branches } = round('version/1.4', BY_HAND);
  for (const x of commits) if (x.parents.length > 1) x.subject = `Merge pull request #1 from someone/${x.sha}`;
  return { commits, branches };
}
const fresh = (branches, started) => branches.map((b) => (b.name === 'brand-new' ? { ...b, started } : b));
const collecting = (branches, started) => branches.map((b) => (b.name === 'version/1.4' ? { ...b, started } : b));

test('without a record of where it was made, a just-made branch is placed by name only (what this adds to)', () => {
  const { commits, branches } = githubRound();
  // brand-new sorts first and takes the collecting branch's commits: the picture is wrong, as before.
  assert.notDeepEqual(drawn(layout({ commits, branches, defaultBranch: 'main' }))['brand-new'], { own: [], fork: '6f6d620', from: 'version/1.4' });
});

test('a just-made branch whose record names the collecting branch starts from it', () => {
  const { commits, branches } = githubRound();
  const b = fresh(branches, { sha: '6f6d620', time: 2000, from: 'version/1.4' });
  for (const list of [b, [...b].reverse()]) expectRound(layout({ commits, branches: list, defaultBranch: 'main' }), 'version/1.4', BY_HAND);
});

test('made from a bare commit, after the collecting branch was made (or when that one has no record), it starts from it', () => {
  const { commits, branches } = githubRound();
  const made = { sha: '6f6d620', time: 2000, from: null };
  for (const older of [null, { sha: '15f059a', time: 1000, from: 'main' }]) {
    const b = collecting(fresh(branches, made), older ?? undefined);
    for (const list of [b, [...b].reverse()]) expectRound(layout({ commits, branches: list, defaultBranch: 'main' }), 'version/1.4', BY_HAND, {}, `${older ? 'older record' : 'no record'}: `);
  }
});

test('a record that names another branch, or a commit the line never had, changes nothing', () => {
  const { commits, branches } = githubRound();
  const before = drawn(layout({ commits, branches, defaultBranch: 'main' }));
  for (const started of [{ sha: '6f6d620', time: 2000, from: 'main' }, { sha: 'elsewhere', time: 2000, from: null }]) {
    assert.deepEqual(drawn(layout({ commits, branches: fresh(branches, started), defaultBranch: 'main' })), before, JSON.stringify(started));
  }
});

test('claimOrder: the branch made later from the other one claims after it; a newer collecting branch does not', () => {
  const bySha = new Map([['s', c('s')]]);
  const line = (name, started) => ({ b: { name, sha: 's', started }, run: new Set(['s']), start: 0 });
  const a = line('a', { sha: 's', time: 1, from: null });
  const z = line('z', { sha: 's', time: 2, from: null });
  assert.deepEqual(claimOrder([a, z], bySha), [a, z]);
  assert.deepEqual(claimOrder([z, a], bySha), [a, z]);
  // a made after z: z goes first, whatever the names say.
  const a2 = line('a', { sha: 's', time: 3, from: null });
  assert.deepEqual(claimOrder([a2, z], bySha), [z, a2]);
  // Same moment, no names: the guessing order stays.
  const z2 = line('z', { sha: 's', time: 3, from: null });
  assert.deepEqual(claimOrder([a2, z2], bySha), [a2, z2]);
});
