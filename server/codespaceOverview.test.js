// Run with: npm test — checks Code Space's overview of the project's parts (web/src/codespaceOverview.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { overviewGraph, overviewRows, overviewLayout, lineWidth, edgeText, partText, overviewArea, OVERVIEW_BOX, HINT_ROOM } from '../web/src/codespaceOverview.js';

const part = (id, name = id) => ({ id, kind: 'subsystem', name, description: null, uses: [], usedBy: [] });
const file = (id, parent, uses = [], extra = {}) => ({ id, kind: 'file', name: id, path: id, parent, uses, usedBy: [], ...extra });
const fn = (file, name, uses = []) => ({ id: `${file}#${name}`, kind: 'function', name, qualified: name, path: file, parent: file, uses, usedBy: [] });
const edgesOf = (list) => list.map((e) => `${e.from}>${e.to}`).sort();

// web uses server; server uses git and claude; claude uses git.
function project() {
  return [
    part('web', 'Web page'), part('server', 'Server'), part('git', 'Git'), part('claude', 'Claude'), part('empty'),
    file('web/a.js', 'web', ['server/s.js']),
    file('web/b.js', 'web', ['server/s.js', 'server/t.js']),
    file('server/s.js', 'server', ['git/g.js', 'claude/c.js']),
    file('server/t.js', 'server', ['server/s.js']),
    file('git/g.js', 'git'),
    file('claude/c.js', 'claude', ['git/g.js']),
    fn('server/s.js', 'run', ['git/g.js#read', 'server/t.js#x']),
    fn('git/g.js', 'read'),
  ];
}

test('the parts and how often each uses another: files using files, and calls', () => {
  const g = overviewGraph(project());
  assert.deepEqual(g.parts.map((p) => p.id), ['web', 'server', 'git', 'claude']); // a part with no files isn't shown
  assert.equal(g.parts.find((p) => p.id === 'server').files, 2);
  assert.deepEqual(edgesOf(g.edges), ['claude>git', 'server>claude', 'server>git', 'web>server']);
  const ws = g.edges.find((e) => e.from === 'web' && e.to === 'server');
  assert.deepEqual([ws.files, ws.calls, ws.weight], [3, 0, 3]);
  const sg = g.edges.find((e) => e.from === 'server' && e.to === 'git');
  assert.deepEqual([sg.files, sg.calls, sg.weight], [1, 1, 2]); // the call within server isn't a link between parts
  assert.equal(overviewGraph(project(), { calls: false }).edges.find((e) => e.from === 'server' && e.to === 'git').weight, 1);
});

test('comparing: parts count their changed files; removed files no longer link', () => {
  const nodes = project();
  nodes.find((n) => n.id === 'web/a.js').change = 'changed';
  nodes.find((n) => n.id === 'web/b.js').change = 'removed';
  nodes.find((n) => n.id === 'git/g.js').changedInside = true;
  const g = overviewGraph(nodes);
  const web = g.parts.find((p) => p.id === 'web');
  assert.deepEqual([web.files, web.changed], [1, 2]);
  assert.equal(g.parts.find((p) => p.id === 'git').changed, 1);
  assert.equal(g.parts.find((p) => p.id === 'server').changed, 0);
  assert.equal(g.edges.find((e) => e.from === 'web').weight, 1);
});

test('rows: parts that use others above the parts they rely on', () => {
  const g = overviewGraph(project());
  const { rows, back } = overviewRows(g.parts.map((p) => p.id), g.edges);
  assert.deepEqual(rows, [['web'], ['server'], ['claude'], ['git']]);
  assert.equal(back.size, 0);
});

test('a loop: the lighter direction goes against the flow, the heavier decides which part is higher', () => {
  const edges = [
    { from: 'a', to: 'b', weight: 10 }, { from: 'b', to: 'a', weight: 2 },
    { from: 'b', to: 'c', weight: 3 }, { from: 'c', to: 'a', weight: 1 },
  ];
  const { rows, back } = overviewRows(['a', 'b', 'c'], edges);
  assert.deepEqual(rows, [['a'], ['b'], ['c']]);
  assert.deepEqual([...back].sort(), ['b>a', 'c>a']);
  // Turned the other way round, so is the picture.
  const flipped = edges.map((e) => ({ ...e, weight: e.from === 'a' ? 2 : e.from === 'b' && e.to === 'a' ? 10 : e.weight }));
  assert.equal(overviewRows(['a', 'b', 'c'], flipped).rows[0][0], 'b');
});

test('every part gets a row, also ones linked to nothing (at the bottom), and rows are ordered to keep links short', () => {
  const edges = [
    { from: 'top', to: 'l', weight: 1 }, { from: 'top', to: 'r', weight: 1 },
    { from: 'l', to: 'll', weight: 1 }, { from: 'r', to: 'rr', weight: 1 },
  ];
  const { rows } = overviewRows(['alone', 'll', 'rr', 'top', 'r', 'l'], edges);
  assert.deepEqual(rows.flat().sort(), ['alone', 'l', 'll', 'r', 'rr', 'top']);
  assert.ok(rows.at(-1).includes('alone'));
  const [mid, low] = [rows[1], rows[2]];
  assert.equal(mid.indexOf('l') < mid.indexOf('r'), low.indexOf('ll') < low.indexOf('rr'));
});

test('layout: rows centred under each other, arrows from the bottom of the user to the top of the used', () => {
  const rows = [['a'], ['b', 'c']];
  const edges = [{ from: 'a', to: 'b', weight: 1 }, { from: 'a', to: 'c', weight: 1 }, { from: 'c', to: 'a', weight: 1 }, { from: 'b', to: 'c', weight: 1 }];
  const lay = overviewLayout(rows, edges, new Set(['c>a']));
  const B = OVERVIEW_BOX;
  assert.equal(lay.width, 2 * B.w + B.gapX + 2 * B.pad);
  assert.equal(lay.height, 2 * B.h + B.gapY + 2 * B.pad);
  const at = new Map(lay.boxes.map((b) => [b.id, b]));
  assert.equal(at.get('a').x + B.w / 2, lay.width / 2);
  assert.equal(at.get('b').y, at.get('c').y);
  assert.ok(at.get('b').x < at.get('c').x);
  const line = new Map(lay.lines.map((l) => [l.key, l]));
  assert.equal(line.get('a>b').back, false);
  assert.match(line.get('a>b').d, new RegExp(`^M[\\d.]+,${at.get('a').y + B.h} `));
  assert.ok(line.get('a>b').d.endsWith(`,${at.get('b').y}`));
  assert.equal(line.get('c>a').back, true); // up
  assert.ok(line.get('c>a').d.endsWith(`,${at.get('a').y + B.h}`));
  assert.equal(line.get('b>c').back, true); // sideways, arcing above the row
  assert.ok(line.get('b>c').mid.y < at.get('b').y);
  // Two arrows leaving one side don't start at the same point.
  assert.notEqual(line.get('a>b').d.split(' ')[0], line.get('a>c').d.split(' ')[0]);
});

test('thickness and plain words', () => {
  assert.ok(lineWidth(1, 10) < lineWidth(5, 10));
  assert.ok(lineWidth(10, 10) <= 8.2);
  assert.equal(lineWidth(0, 0), 1.2);
  const names = { web: 'Web page', server: 'Server' };
  const nameOf = (id) => names[id];
  const text = edgeText({ from: 'web', to: 'server', files: 3, calls: 9, weight: 12 }, nameOf, { mutual: true });
  assert.match(text, /^12 links from Web page to Server\n/);
  assert.match(text, /3 times a file uses a file there, 9 calls/);
  assert.match(text, /Server also uses Web page/);
  assert.match(edgeText({ from: 'web', to: 'server', files: 1, calls: 0, weight: 1 }, nameOf), /^1 link from/);
  const g = overviewGraph(project());
  const pt = partText(g.parts.find((p) => p.id === 'server'), g.edges, (id) => g.parts.find((p) => p.id === id).node.name, { comparing: true });
  assert.match(pt, /^Server: 2 files\nNo changes here\nUses Git \(2 links\), Claude \(1 link\)\nUsed by Web page \(3 links\)/);
});

test('the overview ends above the hint at the bottom of the screen, on wide and narrow screens', () => {
  for (const width of [1600, 900]) {
    const screen = { left: 0, top: 64, width, height: 800 }; // the room below the top bar
    const a = overviewArea(screen);
    const bottom = a.top + a.height;
    assert.ok(bottom <= screen.top + screen.height - HINT_ROOM, `width ${width}: ends at ${bottom}`);
    assert.ok(HINT_ROOM >= 24 + 36, 'room for the hint: 24px up from the bottom and a line of text');
  }
  const wide = overviewArea({ left: 0, top: 64, width: 1600, height: 800 });
  assert.equal(wide.left, 400); // beside the box that explains it
  assert.equal(overviewArea({ left: 0, top: 64, width: 1600, height: 50 }).height, 100); // never smaller than this
});

test('on a phone the overview fills what is under the bar, upright and sideways', () => {
  // The room under Code Space's bar on a phone (phoneCodeArea): upright the bar is two rows, sideways one.
  for (const screen of [{ left: 0, top: 104, width: 390, height: 740 }, { left: 0, top: 56, width: 844, height: 334 }]) {
    const a = overviewArea(screen, { phone: true });
    assert.ok(a.top >= screen.top, 'starts under the bar');
    assert.ok(a.top - screen.top <= 16, `starts right under the bar, not ${a.top - screen.top}px below it`);
    assert.ok(a.top + a.height <= screen.top + screen.height, 'ends on the screen');
    assert.ok(a.height >= screen.height * 0.9, `uses most of the room: ${a.height} of ${screen.height}`);
    assert.equal(a.width, screen.width);
  }
  // Without the phone layout (a narrow computer window) it still starts below the box that explains it.
  const narrow = overviewArea({ left: 0, top: 104, width: 390, height: 740 });
  assert.ok(narrow.top - 104 > 100);
});
