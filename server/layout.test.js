// Run with: npm test — checks the graph layout used by the web UI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layout, mainDropLine, DX, TIP, LABEL_DX, labelOffsetY } from '../web/src/layout.js';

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

// Label rectangle for a named line, using a fixed width per label.
const labelBox = (l, w) => {
  const x = l.tip.x + LABEL_DX;
  const y = l.tip.y + labelOffsetY(l.lane);
  return { x0: x, x1: x + w, y0: y - 14, y1: y + 20 };
};
const hit = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

test('a branch name never sits on top of another line or name on the same lane', () => {
  // Main runs long; short side branches start and stop one after another, so they could share lanes.
  const commits = [];
  const branches = [];
  for (let i = 0; i <= 12; i++) {
    commits.push(c(`m${i}`, ...(i ? [`m${i - 1}`] : [])));
    if (i % 2 === 0 && i < 12) {
      commits.push(c(`s${i}`, `m${i}`));
      branches.push({ name: `feature/some-rather-long-branch-name-${i}`, sha: `s${i}` });
    }
  }
  branches.push({ name: 'main', sha: 'm12' });
  const W = 300;
  const g = layout({ commits, branches, defaultBranch: 'main', labelWidth: () => W });
  const named = g.lines.filter((l) => l.name);

  for (const l of named) {
    const box = labelBox(l, W);
    for (const n of g.nodes.values()) {
      if (n.branch === l.name) continue;
      assert.ok(!hit(box, { x0: n.x - 6, x1: n.x + 6, y0: n.y - 6, y1: n.y + 6 }), `${l.name} label clear of commit ${n.commit.sha}`);
    }
    for (const o of named) {
      if (o !== l) assert.ok(!hit(box, labelBox(o, W)), `${l.name} label clear of ${o.name} label`);
    }
  }
});

test('branches with no commits of their own at the same spot get their own lanes', () => {
  const commits = [c('a'), c('b', 'a'), c('m', 'b')];
  const branches = [{ name: 'main', sha: 'm' }, { name: 'one', sha: 'b' }, { name: 'two', sha: 'b' }, { name: 'three', sha: 'b' }];
  const g = layout({ commits, branches, defaultBranch: 'main' });
  const lanes = g.lines.filter((l) => l.name).map((l) => l.lane);
  assert.equal(new Set(lanes).size, lanes.length);
});

test('names of remote markers on neighbouring commits are moved apart', () => {
  const commits = [c('a'), c('b', 'a'), c('d', 'b'), c('e', 'd')];
  const branches = [{ name: 'main', sha: 'e' }];
  const remoteBranches = [
    { name: 'origin/long-name-here', remote: 'origin', branch: 'x', sha: 'a' },
    { name: 'upstream/another-long-one', remote: 'upstream', branch: 'y', sha: 'b' },
    { name: 'origin/third-long-name', remote: 'origin', branch: 'z', sha: 'd' },
  ];
  const g = layout({ commits, branches, remoteBranches, defaultBranch: 'main' });
  const rows = g.remoteMarks.map((m) => m.labelY);
  assert.notEqual(rows[0], rows[1]);
  assert.notEqual(rows[1], rows[2]);
});

import { youAreHereText, nearestCommit } from '../web/src/youAreHere.js';

test('the "Your project folder" pin says where the project folder is, in plain words', () => {
  let t = youAreHereText({ sha: 'a', branch: 'main', unsaved: 0, behind: null, at: null });
  assert.equal(t.label, 'Your project folder · main');
  assert.deepEqual(t.notes, []);

  t = youAreHereText({ sha: 'a', branch: 'main', unsaved: 2, behind: { count: 3, of: 'origin/main', shared: true }, at: null }, { sharedLabel: 'GitHub' });
  assert.deepEqual(t.notes.map((n) => n.text), ['3 changes behind GitHub', 'unsaved changes in 2 files']);
  assert.deepEqual(t.notes.map((n) => !!n.unsaved), [false, true], 'only the unsaved note opens the changes');
  assert.match(t.title, /haven't been saved yet \(not committed\)\. Click the note to see them\./);

  t = youAreHereText({ sha: 'a', branch: null, unsaved: 1, behind: { count: 1, of: 'main', shared: false }, at: null });
  assert.equal(t.label, 'Your project folder · a specific save point');
  assert.deepEqual(t.notes.map((n) => n.text), ['1 change behind main', 'unsaved changes in 1 file']);

  t = youAreHereText({ sha: 'a', branch: null, unsaved: 0, behind: null, at: 'feature' });
  assert.deepEqual(t.notes.map((n) => n.text), ['same point as feature']);
  assert.doesNotMatch(t.title + t.label, /HEAD|detached|checkout|upstream/i);
});

test('the pin warns only about edited tracked files; new untracked files get a quiet note, or none beside edits', () => {
  // Only untracked output: no warning, just a quiet note that still opens the window.
  let t = youAreHereText({ sha: 'a', branch: 'main', unsaved: 0, untracked: 5, behind: null, at: null });
  assert.deepEqual(t.notes.map((n) => n.text), ['5 new files never committed']);
  assert.equal(t.notes[0].warn, undefined, 'new files are not a warning');
  assert.equal(t.notes[0].untracked, true);
  assert.ok(!t.notes[0].unsaved);
  assert.doesNotMatch(t.notes[0].text, /unsaved/);
  assert.match(t.title, /never committed; moving the folder leaves them as they are/);
  t = youAreHereText({ sha: 'a', branch: 'main', unsaved: 0, untracked: 1, behind: null, at: null });
  assert.deepEqual(t.notes.map((n) => n.text), ['1 new file never committed']);

  // Tracked edits beside new files: the warning counts the edits alone, and the quiet note is left out.
  t = youAreHereText({ sha: 'a', branch: 'main', unsaved: 2, untracked: 7, behind: null, at: null });
  assert.deepEqual(t.notes.map((n) => n.text), ['unsaved changes in 2 files']);
  assert.equal(t.notes[0].warn, true);
});

test('the dragged "Your project folder" pin drops onto the nearest commit dot, or nowhere when none is close', () => {
  const nodes = new Map([
    ['a', { x: 0, y: 0, commit: { sha: 'a' } }],
    ['b', { x: 40, y: 0, commit: { sha: 'b' } }],
  ]);
  assert.equal(nearestCommit(nodes, { x: 28, y: 5 }).commit.sha, 'b');
  assert.equal(nearestCommit(nodes, { x: 5, y: -3 }).commit.sha, 'a');
  assert.equal(nearestCommit(nodes, { x: 20, y: 60 }), null);
  assert.equal(nearestCommit(nodes, { x: 10, y: 60 }, 80).commit.sha, 'a');
});

// A long main line: m0 … m(n-1), each on top of the last.
const mainLine = (n) => Array.from({ length: n }, (_, i) => c(`m${i}`, ...(i ? [`m${i - 1}`] : [])));

test('older history is folded away: only the newest commits are drawn, and the main line fades in from the left', () => {
  const commits = mainLine(100);
  const g = layout({ commits, branches: [{ name: 'main', sha: 'm99' }], defaultBranch: 'main', recent: 40 });
  assert.equal(g.nodes.size, 40);
  assert.ok(!g.nodes.has('m59') && g.nodes.has('m60'));
  assert.equal(g.nodes.get('m60').x, 0, 'the first commit drawn starts the picture');
  assert.deepEqual(g.history, { hidden: 60, start: { x: g.minX, y: 0 } });
  const main = g.lines.find((l) => l.name === 'main');
  assert.ok(main.cut);
  assert.deepEqual(main.points[0], g.history.start, 'the main line comes in out of the fade');
  assert.ok(g.minX < 0);

  const all = layout({ commits, branches: [{ name: 'main', sha: 'm99' }], defaultBranch: 'main' });
  assert.equal(all.nodes.size, 100);
  assert.equal(all.history, null);
  assert.equal(all.minX, 0);
});

test('folding never hides a branch, the open commit, or just a handful of commits', () => {
  const commits = mainLine(100);
  commits.splice(6, 0, c('old1', 'm5')); // oldest first, as git lists them
  commits.push(c('f1', 'm80'));
  const branches = [
    { name: 'main', sha: 'm99' },
    { name: 'old', sha: 'old1' }, // made long ago
    { name: 'fresh', sha: 'f1' },
  ];
  // `old`'s newest commit is near the start, so the history it needs stays.
  const g = layout({ commits, branches, defaultBranch: 'main', recent: 10 });
  assert.ok(g.nodes.has('old1') && g.nodes.has('m6'));
  const named = Object.fromEntries(g.lines.filter((l) => l.name).map((l) => [l.name, l]));
  assert.ok(named.old && named.fresh && named.main);

  // Without it, a recent branch that forked before the fold drifts in from the fade instead.
  const commits2 = [...mainLine(100), c('f1', 'm50'), c('f2', 'f1')];
  const h = layout({ commits: commits2, branches: [{ name: 'main', sha: 'm99' }, { name: 'fresh', sha: 'f2' }], defaultBranch: 'main', recent: 10 });
  const fresh = h.lines.find((l) => l.name === 'fresh');
  assert.ok(h.nodes.has('f1') && h.nodes.has('f2'));
  assert.ok(!h.nodes.has('m50'));
  assert.ok(fresh.cut);
  assert.equal(fresh.points[0].x, h.minX);
  assert.notEqual(fresh.lane, 0);

  // Lines whose commits are all in the folded-away past aren't drawn at all, nor merges from them.
  assert.ok(!h.lines.some((l) => l.points.length === 0));
  assert.ok(h.merges.every((m) => m.from && m.to));

  // The commit the project folder has open stays, however old.
  const k = layout({ commits, branches: [{ name: 'main', sha: 'm99' }], defaultBranch: 'main', recent: 10, keep: ['m30'] });
  assert.ok(k.nodes.has('m30') && !k.nodes.has('m29'));

  // Folding away only a couple of commits isn't worth the fade.
  const few = layout({ commits: mainLine(42), branches: [{ name: 'main', sha: 'm41' }], defaultBranch: 'main', recent: 40 });
  assert.equal(few.history, null);
  assert.equal(few.nodes.size, 42);
});

test('folded-away anonymous strands give their lanes back, so the picture gets shorter', () => {
  // Many old side lines (branches merged and removed long ago), then a long quiet stretch of the main line.
  const commits = [c('m0')];
  for (let i = 1; i <= 8; i++) commits.push(c(`s${i}`, `m${i - 1}`), c(`m${i}`, `m${i - 1}`, `s${i}`));
  for (let i = 9; i < 70; i++) commits.push(c(`m${i}`, `m${i - 1}`));
  const branches = [{ name: 'main', sha: 'm69' }];
  const all = layout({ commits, branches, defaultBranch: 'main' });
  const folded = layout({ commits, branches, defaultBranch: 'main', recent: 40 });
  assert.ok(all.maxY - all.minY > 0);
  assert.equal(folded.maxY - folded.minY, 0, 'only the main line is left');
  assert.equal(folded.lines.length, 1);
});

test('an older short side line reuses a lane next to the main line when that lane is only busy later on', () => {
  // Main m0…m20. An old side line off m2 (its branch removed after merging), a recent one off m15, and a
  // named branch off m17.
  const commits = mainLine(21);
  commits.splice(3, 0, c('old', 'm2'));
  commits[4] = c('m3', 'm2', 'old');
  commits.push(c('new', 'm15'), c('f1', 'm17'));
  commits.find((x) => x.sha === 'm16').parents.push('new');
  const g = layout({ commits, branches: [{ name: 'main', sha: 'm20' }, { name: 'feature', sha: 'f1' }], defaultBranch: 'main', labelWidth: () => 60 });
  const laneOf = (sha) => g.lines.find((l) => l.headSha === sha).lane;
  assert.equal(laneOf('old'), 1, 'the old line sits right next to the main line');
  assert.equal(laneOf('new'), 1, 'the recent line shares that lane, further right');
  assert.notEqual(laneOf('f1'), 0);
  assert.ok(Math.max(...g.lines.map((l) => l.lane)) <= 2, 'no line is pushed far out');
});

test('lines that overlap left to right never share a lane', () => {
  // A long, busy history: side lines of different lengths, some named, most merged and removed.
  let seed = 7;
  const rnd = (n) => ((seed = (seed * 1103515245 + 12345) % 2147483648) % n);
  const commits = [c('m0')];
  const branches = [];
  let m = 0;
  for (let i = 1; i <= 60; i++) {
    const len = 1 + rnd(5);
    let prev = `m${m}`;
    for (let k = 0; k < len; k++) {
      commits.push(c(`s${i}_${k}`, prev));
      prev = `s${i}_${k}`;
    }
    if (rnd(4) === 0) branches.push({ name: `feature/thing-${i}`, sha: prev });
    else {
      commits.push(c(`m${m + 1}`, `m${m}`, prev));
      m++;
    }
    if (rnd(2)) {
      commits.push(c(`m${m + 1}`, `m${m}`));
      m++;
    }
  }
  branches.push({ name: 'main', sha: `m${m}` });
  const W = 120;
  const labelWidth = () => W;
  for (const recent of [Infinity, 40]) {
    const g = layout({ commits, branches, defaultBranch: 'main', labelWidth, recent });
    const ranges = g.lines.map((l) => {
      const xs = l.points.map((p) => p.x);
      const end = Math.max(...xs) + (l.name && l.tip ? LABEL_DX + W : 0);
      return { l, x0: Math.min(...xs), x1: end };
    });
    for (const a of ranges) {
      if (a.l.lane === 0) assert.equal(a.l.name, 'main', 'lane 0 is only for the main line');
      for (const b of ranges) {
        if (a === b || a.l.lane !== b.l.lane) continue;
        assert.ok(a.x1 < b.x0 || b.x1 < a.x0, `${a.l.name ?? a.l.headSha} and ${b.l.name ?? b.l.headSha} overlap on lane ${a.l.lane}`);
      }
    }
  }
});

test('releases are flags above their commit, one per commit, oldest name first, not on top of each other', () => {
  const commits = [c('a'), c('b', 'a'), c('d', 'b')];
  const releases = [
    { name: 'v1.1', sha: 'b' }, // newest first, as the server sends them
    { name: 'v1.0', sha: 'a' },
    { name: 'first', sha: 'a' },
    { name: 'gone', sha: 'zzz' }, // not drawn (folded away or not here)
  ];
  const g = layout({ commits, branches: [{ name: 'main', sha: 'd' }], releases, defaultBranch: 'main' });
  assert.deepEqual(g.releaseMarks.map((m) => [m.sha, m.names]), [['a', ['first', 'v1.0']], ['b', ['v1.1']]]);
  for (const m of g.releaseMarks) {
    assert.equal(m.node, g.nodes.get(m.sha));
    assert.ok(m.labelY < 0, 'above the commit');
  }
  // Neighbouring flags that would run into each other take different rows.
  const [p, q] = g.releaseMarks;
  if (p.node.x + p.width > q.node.x && p.node.y === q.node.y) assert.notEqual(p.labelY, q.labelY);
  assert.deepEqual(layout({ commits, branches: [{ name: 'main', sha: 'd' }], defaultBranch: 'main' }).releaseMarks, []);

  // The "Your project folder" pin sits just above its commit: a flag there goes above the pin.
  const pinned = layout({ commits, branches: [{ name: 'main', sha: 'd' }], releases: [{ name: 'v2', sha: 'd' }], pinned: [{ sha: 'd', width: 120, rows: 1 }], defaultBranch: 'main' });
  const flag = pinned.releaseMarks[0];
  assert.ok(flag.labelY <= -44 || flag.dx > 7, 'flag clear of the pin');
});

test("while a branch is dragged, the main line's drop line runs from its end-dot to the picture's right edge", () => {
  // An autopilot branch far ahead of main: main ends early, the branch runs on.
  const commits = [c('a'), c('b', 'a'), c('p1', 'b'), c('p2', 'p1'), c('p3', 'p2'), c('p4', 'p3')];
  const branches = [{ name: 'main', sha: 'b' }, { name: 'autopilot', sha: 'p4' }];
  const g = layout({ commits, branches, defaultBranch: 'main' });
  const main = g.lines.find((l) => l.name === 'main');
  const ap = g.lines.find((l) => l.name === 'autopilot');
  assert.ok(ap.tip.x > main.tip.x, 'the dragged branch reaches further than the main line');

  const view = { x: 40, y: 0, k: 1 };
  const right = ap.tip.x + 400;
  const at = mainDropLine({ lines: g.lines, defaultBranch: 'main', source: 'autopilot', view, right });
  assert.deepEqual(at, { x1: main.tip.x, x2: right - 40, y: main.tip.y }, 'starts at the end-dot, ends at the right edge, on the main row');
  assert.equal(at.y, 0, "it carries on the main line's own row");

  // Zoomed: the right edge is turned into picture coordinates.
  const zoomed = mainDropLine({ lines: g.lines, defaultBranch: 'main', source: 'autopilot', view: { x: 10, y: 0, k: 0.5 }, right: 1000 });
  assert.equal(zoomed.x2, (1000 - 10) / 0.5);
});

test('no drop line for the main line itself, without a drag, or when its end-dot is already off to the right', () => {
  const commits = [c('a'), c('b', 'a'), c('f1', 'b')];
  const branches = [{ name: 'main', sha: 'b' }, { name: 'feature', sha: 'f1' }];
  const { lines } = layout({ commits, branches, defaultBranch: 'main' });
  const main = lines.find((l) => l.name === 'main');
  const base = { lines, defaultBranch: 'main', view: { x: 0, y: 0, k: 1 }, right: main.tip.x + 500 };
  assert.equal(mainDropLine({ ...base, source: 'main' }), null, 'dragging the main line itself');
  assert.equal(mainDropLine({ ...base, source: null }), null, 'nothing dragged');
  assert.equal(mainDropLine({ ...base, source: 'feature', right: main.tip.x - 1 }), null, 'end-dot past the right edge');
  assert.equal(mainDropLine({ ...base, source: 'feature', right: undefined }), null, 'picture size unknown');
  assert.ok(mainDropLine({ ...base, source: 'feature' }), 'any other branch gets it');
  // GitHub's copy of the main line (origin/main) is not the main line here: the drop line still starts at main's own end.
  const withRemote = [...lines, { name: 'origin/main', remote: true, tip: { x: main.tip.x + 300, y: 120 } }];
  assert.equal(mainDropLine({ ...base, lines: withRemote, source: 'origin/main' }).x1, main.tip.x);
});

test('two lines starting at the same commit: the one whose newest commit is older owns it, whatever the names', () => {
  // main: base-m(merge of a1) · trimmed: a1 (merged into main) · saved: s1 on top of a1, not merged.
  // "saved" sorts before "trimmed", but it grew out of "trimmed", so "trimmed" keeps a1.
  const commits = [c('base'), c('a1', 'base'), c('m', 'base', 'a1'), c('s1', 'a1')];
  const branches = [
    { name: 'main', sha: 'm' },
    { name: 'saved/2026-12-13', sha: 's1' },
    { name: 'trimmed-video', sha: 'a1' },
  ];
  const g = layout({ commits, branches, defaultBranch: 'main' });
  const byName = Object.fromEntries(g.lines.filter((l) => l.name).map((l) => [l.name, l]));

  assert.equal(g.nodes.get('a1').branch, 'trimmed-video', 'the older line owns the shared commit');
  assert.equal(g.nodes.get('s1').branch, 'saved/2026-12-13');
  const ownedBy = (name) => [...g.nodes.values()].filter((n) => n.branch === name).map((n) => n.commit.sha);
  assert.deepEqual(ownedBy('trimmed-video'), ['a1']);
  assert.deepEqual(ownedBy('saved/2026-12-13'), ['s1'], 'the newer line owns only its own commit');
  assert.equal(byName['saved/2026-12-13'].points[0], g.nodes.get('a1'), 'the newer line forks from the shared commit');
  assert.equal(byName['saved/2026-12-13'].points[1], g.nodes.get('s1'));
  assert.equal(g.merges.length, 1);
  assert.equal(g.merges[0].from, g.nodes.get('a1'), 'the merge goes from the older line');
  assert.equal(g.merges[0].to, g.nodes.get('m'));
  assert.equal(g.merges[0].branch, 'main');
});
