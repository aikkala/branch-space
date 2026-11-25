// Run with: npm test — checks what Code Space's focus view shows and where (web/src/codespaceFocus.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { focusGraph, focusLayout, focusCurve, hasSymbolLinks, linksOf, FOCUS_BOX } from '../web/src/codespaceFocus.js';

// A small project: app uses api and util; api uses util and db; cli uses app; tests uses cli.
function model(extra = []) {
  const file = (id, uses, usedBy) => ({ id, kind: 'file', name: id, path: id, uses, usedBy });
  const nodes = [
    file('app.js', ['api.js', 'util.js'], ['cli.js']),
    file('api.js', ['util.js', 'db.js'], ['app.js']),
    file('util.js', [], ['app.js', 'api.js']),
    file('db.js', [], ['api.js']),
    file('cli.js', ['app.js'], ['tests.js']),
    file('tests.js', ['cli.js'], []),
    file('alone.js', [], []),
    { id: 'app.js#start', kind: 'function', name: 'start', qualified: 'start', path: 'app.js', parent: 'app.js', uses: [], usedBy: [] },
    ...extra,
  ];
  return new Map(nodes.map((n) => [n.id, n]));
}
const ids = (g, col) => g.columns.get(col)?.ids ?? [];

test('one step: what it uses on the right, what uses it on the left', () => {
  const g = focusGraph('app.js', model());
  assert.deepEqual(ids(g, 0), ['app.js']);
  assert.deepEqual(ids(g, 1), ['api.js', 'util.js']);
  assert.deepEqual(ids(g, -1), ['cli.js']);
  assert.equal(g.columns.has(2), false);
  assert.equal(g.viaFile, null);
  assert.deepEqual(g.edges.map((e) => `${e.from}>${e.to}`).sort(), ['app.js>api.js', 'app.js>util.js', 'cli.js>app.js']);
});

test('two steps go one further out, and nothing shows twice', () => {
  const g = focusGraph('app.js', model(), { depth: 2 });
  assert.deepEqual(ids(g, 2), ['db.js']); // util.js is already one step away
  assert.deepEqual(ids(g, -2), ['tests.js']);
  const all = [...g.columns.values()].flatMap((c) => c.ids);
  assert.equal(new Set(all).size, all.length);
  assert.ok(g.edges.some((e) => e.from === 'api.js' && e.to === 'db.js'));
  assert.ok(g.edges.some((e) => e.from === 'tests.js' && e.to === 'cli.js'));
});

test('lines only join neighbouring columns, with the box on the left first', () => {
  const g = focusGraph('app.js', model(), { depth: 2 });
  const col = new Map([...g.columns].flatMap(([c, v]) => v.ids.map((id) => [id, c])));
  for (const e of g.edges) assert.equal(col.get(e.b) - col.get(e.a), 1);
});

test('a class or function uses its file’s connections while the model has no links between them', () => {
  const byId = model();
  assert.equal(hasSymbolLinks(byId.values()), false);
  const g = focusGraph('app.js#start', byId);
  assert.equal(g.viaFile.id, 'app.js');
  assert.deepEqual(ids(g, 1), ['api.js', 'util.js']);
  assert.deepEqual(ids(g, -1), ['cli.js']);
  assert.ok(g.edges.some((e) => e.from === 'app.js#start' && e.to === 'api.js'));
});

test('once classes and functions are linked, their own links are used', () => {
  const byId = model([
    { id: 'api.js#get', kind: 'function', name: 'get', qualified: 'get', path: 'api.js', parent: 'api.js', uses: [], usedBy: ['app.js#run'] },
    { id: 'app.js#run', kind: 'function', name: 'run', qualified: 'run', path: 'app.js', parent: 'app.js', uses: ['api.js#get'], usedBy: [] },
  ]);
  const symbolLinks = hasSymbolLinks(byId.values());
  assert.equal(symbolLinks, true);
  assert.equal(linksOf(byId.get('app.js#run'), byId, symbolLinks).viaFile, null);
  const g = focusGraph('app.js#run', byId, { symbolLinks });
  assert.equal(g.viaFile, null);
  assert.deepEqual(ids(g, 1), ['api.js#get']);
  assert.deepEqual(ids(g, -1), []);
});

test('a file whose calls are worked out gives its classes and functions their own links, even when they have none', () => {
  const byId = model([
    { id: 'go.go', kind: 'file', name: 'go.go', path: 'go.go', uses: ['util.js'], usedBy: [] },
    { id: 'go.go#Run', kind: 'function', name: 'Run', qualified: 'Run', path: 'go.go', parent: 'go.go', uses: [], usedBy: [] },
  ]);
  byId.get('app.js').callLinks = true;
  const symbolLinks = true; // some other class or function in the model is linked
  assert.deepEqual(linksOf(byId.get('app.js#start'), byId, symbolLinks), { uses: [], usedBy: [], viaFile: null });
  const g = focusGraph('app.js#start', byId, { symbolLinks });
  assert.equal(g.viaFile, null);
  assert.deepEqual(ids(g, 1), []);
  // A file whose calls aren't worked out (no callLinks) still lends its own links once anything is linked: Go here.
  byId.get('go.go').callLinks = false;
  assert.equal(linksOf(byId.get('go.go#Run'), byId, symbolLinks).viaFile.id, 'go.go');
});

test('something that both uses and is used by the middle sits on the right, with a line each way', () => {
  const byId = model();
  byId.get('cli.js').usedBy.push('app.js');
  byId.get('app.js').uses.push('cli.js');
  const g = focusGraph('app.js', byId);
  assert.ok(ids(g, 1).includes('cli.js'));
  assert.ok(!ids(g, -1).includes('cli.js'));
  assert.equal(g.edges.filter((e) => e.a === 'app.js' && e.b === 'cli.js').length, 2);
});

test('long columns are cut short, the rest kept for an "and N more" box', () => {
  const extra = [];
  const hub = { id: 'hub.js', kind: 'file', name: 'hub.js', path: 'hub.js', uses: [], usedBy: [] };
  for (let i = 0; i < 20; i++) {
    const id = `f${String(i).padStart(2, '0')}.js`;
    extra.push({ id, kind: 'file', name: id, path: id, uses: [], usedBy: ['hub.js'] });
    hub.uses.push(id);
  }
  const g = focusGraph('hub.js', model([hub, ...extra]), { max: 12 });
  assert.equal(ids(g, 1).length, 12);
  assert.equal(g.columns.get(1).more.length, 8);
  const lay = focusLayout(g);
  assert.equal(lay.more.length, 1);
  assert.equal(lay.more[0].ids.length, 8);
});

test('unknown things are skipped, and an unknown middle gives nothing', () => {
  const byId = model();
  byId.get('app.js').uses.push('gone.js');
  assert.ok(!ids(focusGraph('app.js', byId), 1).includes('gone.js'));
  assert.equal(focusGraph('nope.js', byId), null);
});

test('something with no connections is shown alone', () => {
  const g = focusGraph('alone.js', model(), { depth: 2 });
  assert.deepEqual([...g.columns.values()].flatMap((c) => c.ids), ['alone.js']);
  assert.equal(g.edges.length, 0);
});

test('the layout puts columns left to right without overlaps, the middle in the middle', () => {
  const g = focusGraph('app.js', model(), { depth: 2 });
  const lay = focusLayout(g);
  const byCol = new Map();
  for (const b of lay.boxes) {
    if (!byCol.has(b.col)) byCol.set(b.col, []);
    byCol.get(b.col).push(b);
  }
  const xs = [...byCol.keys()].sort((a, b) => a - b).map((c) => byCol.get(c)[0].x);
  for (let i = 1; i < xs.length; i++) assert.ok(xs[i] >= xs[i - 1] + FOCUS_BOX.w);
  for (const col of byCol.values()) {
    const ys = col.map((b) => b.y).sort((a, b) => a - b);
    for (let i = 1; i < ys.length; i++) assert.ok(ys[i] >= ys[i - 1] + FOCUS_BOX.h);
  }
  const centre = lay.boxes.find((b) => b.id === 'app.js');
  assert.ok(Math.abs(centre.x + FOCUS_BOX.w / 2 - lay.width / 2) < 1);
  for (const b of lay.boxes) {
    assert.ok(b.x >= 0 && b.x + FOCUS_BOX.w <= lay.width);
    assert.ok(b.y >= 0 && b.y + FOCUS_BOX.h <= lay.height);
  }
  assert.match(focusCurve(lay.boxes[0], centre), /^M[\d.]+,[\d.]+ C/);
});
