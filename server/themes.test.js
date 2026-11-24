// Run with: npm test — checks the themes chosen in Settings and the line shapes they draw.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { THEMES, DEFAULT_THEME, themeById, loadTheme, saveTheme, vineLeaves } from '../web/src/themes.js';
import { flowPath, mergePath, DX } from '../web/src/layout.js';

const memory = (init = {}) => {
  const m = new Map(Object.entries(init));
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), map: m };
};

test('there is a space, jungle, circuit board and sewer theme, space being the default', () => {
  assert.deepEqual(THEMES.map((t) => t.id), ['space', 'jungle', 'circuit', 'sewer']);
  assert.equal(DEFAULT_THEME, 'space');
  for (const t of THEMES) assert.ok(t.name && t.description && t.shape && t.backdrop, t.id);
});

test('an unknown or missing theme falls back to the default', () => {
  assert.equal(themeById('nope').id, 'space');
  assert.equal(themeById(undefined).id, 'space');
  assert.equal(loadTheme(memory()), 'space');
  assert.equal(loadTheme(memory({ 'branch-space:theme': 'gone' })), 'space');
  assert.equal(loadTheme(undefined), 'space');
  assert.equal(loadTheme({ getItem: () => { throw new Error('blocked'); } }), 'space');
});

test('a chosen theme is remembered', () => {
  const s = memory();
  assert.equal(saveTheme('sewer', s), 'sewer');
  assert.equal(loadTheme(s), 'sewer');
  assert.equal(saveTheme('bogus', s), 'space', 'unknown ids are stored as the default');
});

test('every theme sets the same colours and line settings in styles.css', () => {
  const css = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8');
  const varsOf = (id) => {
    const m = css.match(new RegExp(`\\[data-theme="${id}"\\] \\{([^}]*)\\}`));
    assert.ok(m, `styles.css has a block for ${id}`);
    return [...m[1].matchAll(/(--[\w-]+):/g)].map((x) => x[1]).sort();
  };
  const space = varsOf('space');
  assert.ok(space.includes('--line-core-width') && space.includes('--c-default'));
  for (const t of THEMES) assert.deepEqual(varsOf(t.id), space, `${t.id} sets the same variables as space`);
});

const points = [{ x: 0, y: 0 }, { x: 200, y: 78 }];

test('the space and jungle lines bend in a smooth curve; others square off', () => {
  assert.equal(flowPath(points), flowPath(points, 'curve'));
  assert.match(flowPath(points, 'curve'), /C/);
  const trace = flowPath(points, 'trace');
  assert.doesNotMatch(trace, /[CQ]/, 'a wire is all straight pieces');
  const pipe = flowPath(points, 'pipe');
  assert.match(pipe, /Q/, 'a pipe has rounded elbows');
  for (const d of [trace, pipe]) {
    assert.ok(d.startsWith('M0,0'), d);
    assert.ok(d.endsWith(' L200,78'), `${d} ends where the line ends`);
    assert.ok(d.includes(`${DX / 2},`), `${d} turns halfway into the bend`);
  }
});

test('a wire turns with 45° corners', () => {
  const nums = flowPath(points, 'trace').match(/-?[\d.]+/g).map(Number);
  const pts = [];
  for (let i = 0; i < nums.length; i += 2) pts.push({ x: nums[i], y: nums[i + 1] });
  for (let i = 1; i < pts.length; i++) {
    const dx = Math.abs(pts[i].x - pts[i - 1].x);
    const dy = Math.abs(pts[i].y - pts[i - 1].y);
    assert.ok(dx === 0 || dy === 0 || Math.abs(dx - dy) < 1e-9, `segment ${i} is straight across, up/down or at 45°`);
  }
});

test('merge strands and drag lines going backwards still draw in every shape', () => {
  for (const shape of ['curve', 'trace', 'pipe']) {
    assert.doesNotMatch(mergePath({ x: 0, y: 0 }, { x: 128, y: -78 }, shape), /NaN/);
    assert.doesNotMatch(mergePath({ x: 100, y: 0 }, { x: 20, y: 50 }, shape), /NaN/);
    assert.equal(mergePath({ x: 0, y: 0 }, { x: 100, y: 0 }, shape).includes('NaN'), false);
  }
});

test('vine leaves grow along straight stretches, alternating sides, never on a bend', () => {
  const leaves = vineLeaves([{ x: 0, y: 0 }, { x: 300, y: 78 }], { dx: 64 });
  assert.ok(leaves.length >= 5);
  for (const l of leaves) {
    assert.equal(l.y, 78);
    assert.ok(l.x > 64 && l.x < 300, `leaf at ${l.x} is past the bend and before the end`);
  }
  leaves.slice(1).forEach((l, i) => assert.equal(l.side, -leaves[i].side));
  assert.deepEqual(vineLeaves([{ x: 0, y: 0 }]), []);
});
