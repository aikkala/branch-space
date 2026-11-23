// Run with: npm test — checks Code Space's layout, search and camera (web/src/codespaceLayout.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  codeSpaceLayout, placeSymbols, searchNodes, fileRadius, commonFolder, fitView, flightView, hash32, FILE_GAP, GROUP_GAP,
} from '../web/src/codespaceLayout.js';

const group = (id) => ({ id, kind: 'subsystem', name: id, parent: null });
const file = (path, parent, symbolCount = 2) => ({ id: path, kind: 'file', name: path.split('/').pop(), path, parent, symbolCount });

function project(extra = []) {
  const nodes = [group('folder:server'), group('folder:web'), group('folder:')];
  for (let i = 0; i < 40; i++) nodes.push(file(`server/part${i}.js`, 'folder:server', i % 7));
  for (let i = 0; i < 12; i++) nodes.push(file(`server/sub/deep${i}.js`, 'folder:server'));
  for (let i = 0; i < 25; i++) nodes.push(file(`web/src/View${i}.jsx`, 'folder:web', 3));
  nodes.push(file('setup.py', 'folder:'));
  return { nodes: [...nodes, ...extra] };
}

const overlaps = (a, b, gap) => Math.hypot(a.x - b.x, a.y - b.y) < a.r + b.r + gap - 1e-6;

test('the layout is the same every time for the same code', () => {
  const a = codeSpaceLayout(project());
  const b = codeSpaceLayout(project());
  assert.deepEqual([...a.files], [...b.files]);
  assert.deepEqual([...a.groups], [...b.groups]);
});

test('files and clusters do not overlap, and every file sits inside its cluster', () => {
  const m = project();
  const g = codeSpaceLayout(m);
  const files = [...g.files.values()];
  for (let i = 0; i < files.length; i++) {
    for (let j = i + 1; j < files.length; j++) assert.ok(!overlaps(files[i], files[j], FILE_GAP), 'two files overlap');
  }
  const groups = [...g.groups.values()];
  for (let i = 0; i < groups.length; i++) {
    for (let j = i + 1; j < groups.length; j++) assert.ok(!overlaps(groups[i], groups[j], GROUP_GAP), 'two clusters overlap');
  }
  for (const n of m.nodes.filter((x) => x.kind === 'file')) {
    const f = g.files.get(n.id);
    const c = g.groups.get(n.parent);
    assert.ok(Math.hypot(f.x - c.x, f.y - c.y) + f.r <= c.r, `${n.id} sticks out of its cluster`);
  }
});

test('the same file stays in the same place when another branch adds or removes other files', () => {
  const base = codeSpaceLayout(project());
  // Another branch: a new file in another cluster, and a file removed from a third.
  const other = project([file('web/src/Extra.jsx', 'folder:web', 3)]);
  other.nodes = other.nodes.filter((n) => n.id !== 'setup.py');
  other.nodes.push(file('notes.py', 'folder:'));
  const changed = codeSpaceLayout(other);
  for (const p of ['server/part3.js', 'server/sub/deep4.js', 'server/part39.js']) {
    assert.deepEqual(changed.files.get(p), base.files.get(p), `${p} moved`);
  }
  // A new file in the same cluster nudges a few of its neighbours there (here: at most an eighth of 52), not all.
  const grown = codeSpaceLayout(project([file('server/part3b.js', 'folder:server', 2)]));
  const moved = [...base.files.keys()].filter((p) => p.startsWith('server/') && JSON.stringify(grown.files.get(p)) !== JSON.stringify(base.files.get(p)));
  assert.ok(moved.length <= 6, `${moved.length} files moved: ${moved.join(', ')}`);
});

test('a file gaining a function keeps its size (sizes come in steps)', () => {
  assert.equal(fileRadius(3), fileRadius(4));
  assert.ok(fileRadius(200) > fileRadius(2));
});

test('files of the same folder are seeded near each other', () => {
  const g = codeSpaceLayout(project());
  const centre = (prefix) => {
    const ps = [...g.files].filter(([id]) => id.startsWith(prefix)).map(([, p]) => p);
    return { x: ps.reduce((s, p) => s + p.x, 0) / ps.length, y: ps.reduce((s, p) => s + p.y, 0) / ps.length };
  };
  const deep = centre('server/sub/');
  const deepFiles = [...g.files].filter(([id]) => id.startsWith('server/sub/')).map(([, p]) => p);
  const spreadDeep = deepFiles.reduce((s, p) => s + Math.hypot(p.x - deep.x, p.y - deep.y), 0) / deepFiles.length;
  const all = [...g.files].filter(([id]) => id.startsWith('server/')).map(([, p]) => p);
  const c = centre('server/');
  const spreadAll = all.reduce((s, p) => s + Math.hypot(p.x - c.x, p.y - c.y), 0) / all.length;
  assert.ok(spreadDeep < spreadAll, 'a folder\'s files should be closer together than the whole cluster');
});

test('common folder of a cluster', () => {
  assert.equal(commonFolder(['src/a/x.js', 'src/a/b/y.js']), 'src/a');
  assert.equal(commonFolder(['src/x.js', 'web/y.js']), '');
  assert.equal(commonFolder(['x.js']), '');
});

test('a class\'s methods follow it on the spiral around its file', () => {
  const f = { id: 'a.py', x: 100, y: 50 };
  const syms = [
    { id: 'a.py#zeta', kind: 'function', qualified: 'zeta', parent: 'a.py' },
    { id: 'a.py#Thing', kind: 'class', qualified: 'Thing', parent: 'a.py' },
    { id: 'a.py#Thing.go', kind: 'method', qualified: 'Thing.go', parent: 'a.py#Thing' },
    { id: 'a.py#Thing.at', kind: 'method', qualified: 'Thing.at', parent: 'a.py#Thing' },
  ];
  const at = placeSymbols(f, syms);
  assert.deepEqual([...at.keys()], ['a.py#Thing', 'a.py#Thing.at', 'a.py#Thing.go', 'a.py#zeta']);
  assert.equal(at.get('a.py#Thing.go').depth, 1);
  const pts = [...at.values()];
  for (let i = 1; i < pts.length; i++) assert.ok(Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y) > 8, 'symbols too close');
  // Everything stays within the room the file was given.
  for (const p of pts) assert.ok(Math.hypot(p.x - f.x, p.y - f.y) < fileRadius(syms.length));
  // A file with many symbols still fits in its room.
  const many = Array.from({ length: 120 }, (_, i) => ({ id: `b#f${i}`, kind: 'function', qualified: `f${i}`, parent: 'b' }));
  const atMany = placeSymbols({ id: 'b', x: 0, y: 0 }, many);
  for (const p of atMany.values()) assert.ok(Math.hypot(p.x, p.y) < fileRadius(120));
});

test('search finds names first, then paths and descriptions; every word must match', () => {
  const nodes = [
    { id: 'server/repo.js', kind: 'file', name: 'repo.js', path: 'server/repo.js', description: 'Git reads and merges.' },
    { id: 'server/repo.js#Repo', kind: 'class', name: 'Repo', qualified: 'Repo', path: 'server/repo.js', description: 'Everything about the repository.' },
    { id: 'server/jobs.js#runJob', kind: 'function', name: 'runJob', qualified: 'runJob', path: 'server/jobs.js', description: 'Starts Claude on a branch and merges nothing.' },
    { id: 'server/repo.js#Repo.merge', kind: 'method', name: 'merge', qualified: 'Repo.merge', path: 'server/repo.js', description: null },
  ];
  assert.equal(searchNodes(nodes, 'repo')[0].id, 'server/repo.js#Repo');
  assert.equal(searchNodes(nodes, 'merge')[0].id, 'server/repo.js#Repo.merge', 'a name beats a description');
  assert.deepEqual(searchNodes(nodes, 'claude branch').map((n) => n.id), ['server/jobs.js#runJob']);
  assert.deepEqual(searchNodes(nodes, 'claude nothing-like-this'), []);
  assert.deepEqual(searchNodes(nodes, '  '), []);
  assert.equal(searchNodes(nodes, 'jobs.js')[0].id, 'server/jobs.js#runJob');
});

test('the camera fits a box and flies between views, pulling back on long trips', () => {
  const area = { left: 0, top: 0, width: 1000, height: 600 };
  const v = fitView({ minX: -500, minY: -300, maxX: 500, maxY: 300 }, area);
  assert.ok(Math.abs(v.k - 0.9) < 1e-9);
  assert.ok(Math.abs(v.x - 500) < 1e-9 && Math.abs(v.y - 300) < 1e-9);
  const a = { x: 0, y: 0, k: 2 };
  const b = { x: -20000, y: 0, k: 2 };
  assert.deepEqual(flightView(a, b, 0, area), { ...a, x: a.x, y: a.y });
  const end = flightView(a, b, 1, area);
  assert.ok(Math.abs(end.x - b.x) < 1e-6 && Math.abs(end.k - b.k) < 1e-9);
  assert.ok(flightView(a, b, 0.5, area).k < 2, 'pulls back half way');
});

test('hash spreads similar names', () => {
  assert.notEqual(hash32('a1') % 360, hash32('a2') % 360);
  assert.equal(hash32('same'), hash32('same'));
});

test('comparing: things that are gone never move the code that is there', () => {
  const plain = codeSpaceLayout(project());
  const ghost = (f) => ({ ...f, change: 'removed' });
  const withGhosts = codeSpaceLayout(project([
    group('folder:old'),
    ghost(file('old/legacy.js', 'folder:old', 4)),
    ghost(file('server/removed.js', 'folder:server', 5)),
    ghost(file('server/sub/gone.js', 'folder:server', 1)),
  ]));
  for (const [id, f] of plain.files) assert.deepEqual(withGhosts.files.get(id), f, `${id} stays put`);
  for (const [id, g] of plain.groups) assert.deepEqual(withGhosts.groups.get(id), g, `${id} stays put`);
  assert.ok(withGhosts.files.has('server/removed.js'));
  assert.ok(withGhosts.groups.has('folder:old'));
  const all = [...withGhosts.files.values()];
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) assert.ok(!overlaps(all[i], all[j], FILE_GAP), 'no overlaps');

  const syms = [
    { id: 'a#A', kind: 'class', name: 'A', qualified: 'A', parent: 'a' },
    { id: 'a#A.run', kind: 'method', name: 'run', qualified: 'A.run', parent: 'a#A' },
    { id: 'a#f', kind: 'function', name: 'f', qualified: 'f', parent: 'a' },
  ];
  const before = placeSymbols({ id: 'a', x: 0, y: 0 }, syms);
  const after = placeSymbols({ id: 'a', x: 0, y: 0 }, [...syms, { id: 'a#A.old', kind: 'method', name: 'old', qualified: 'A.old', parent: 'a#A', change: 'removed' }]);
  for (const [id, p] of before) assert.deepEqual(after.get(id), p);
  assert.equal([...after.keys()].pop(), 'a#A.old', 'the ghost goes last');
});
