// Run with: npm test
// Keeping the branch picture in sight after it changes (web/src/viewKeep.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keepInSight, lostLines, pictureKeys } from '../web/src/viewKeep.js';

const screen = { width: 1000, height: 800 };
const graph = { minX: 0, width: 400, minY: -100, maxY: 100 };

test('a picture in a fair part of the view is left exactly where it is', () => {
  const view = { x: 100, y: 400, k: 1 };
  assert.equal(keepInSight(view, graph, screen), view);
  // Panned so only its newest end is in sight, but a fair part: still left alone.
  const edge = { x: -200, y: 400, k: 1 };
  assert.equal(keepInSight(edge, graph, screen), edge);
});

test('a picture far off to the right slides back to its nearest edge', () => {
  const view = { x: 3000, y: 400, k: 1 };
  const moved = keepInSight(view, graph, screen);
  assert.notEqual(moved, view);
  assert.equal(moved.k, 1);
  assert.equal(moved.y, 400);
  // Its left edge is now about half way in from the right of the screen.
  assert.ok(moved.x < 1000 && moved.x > 500, `x ${moved.x}`);
});

test('a picture off to the left (the graph got narrower) comes back from the left', () => {
  const view = { x: -5000, y: 400, k: 1 };
  const moved = keepInSight(view, graph, screen);
  const rightEdge = moved.x + (graph.width + 200) * moved.k;
  assert.ok(rightEdge > 0 && rightEdge < 500, `right edge ${rightEdge}`);
});

test('only a sliver in sight counts as out of sight', () => {
  const view = { x: -570, y: 400, k: 1 }; // 30 px of a 600 px wide picture
  const moved = keepInSight(view, graph, screen);
  assert.notEqual(moved, view);
  assert.ok(moved.x + 600 >= 150);
});

test('above or below the screen slides vertically only', () => {
  const below = keepInSight({ x: 100, y: 5000, k: 1 }, graph, screen);
  assert.equal(below.x, 100);
  assert.ok(below.y + graph.minY < 800 && below.y > 400);
  const above = keepInSight({ x: 100, y: -5000, k: 1 }, graph, screen);
  assert.ok(above.y + graph.maxY > 60);
});

test('a zoomed-in picture bigger than the screen is left alone while it fills the screen', () => {
  const view = { x: -800, y: 300, k: 3 };
  assert.equal(keepInSight(view, graph, screen), view);
});

test('odd input changes nothing', () => {
  const view = { x: NaN, y: 0, k: 1 };
  assert.equal(keepInSight(view, graph, screen), view);
  assert.equal(keepInSight(null, graph, screen), null);
  assert.equal(keepInSight({ x: 0, y: 0, k: 1 }, null, screen).x, 0);
});

test('lostLines notices removed branches but not new or unchanged ones', () => {
  const before = pictureKeys({ lines: [{ name: 'main' }, { name: 'a' }, { name: 'a', remote: true }] });
  assert.equal(lostLines(before, { lines: [{ name: 'main' }, { name: 'a' }, { name: 'a', remote: true }, { name: 'b' }] }), false);
  assert.equal(lostLines(before, { lines: [{ name: 'main' }, { name: 'a', remote: true }] }), true);
  assert.equal(lostLines(before, { lines: [{ name: 'main' }, { name: 'a' }] }), true);
  assert.equal(lostLines(new Set(), { lines: [] }), false);
});
