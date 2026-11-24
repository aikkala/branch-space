// Run with: npm test — the chat panel can be moved, resized and made full screen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clampBox, moveBox, resizeBox, loadPlacement, savePlacement, MIN_W, MIN_H } from '../web/src/chatPlacement.js';

const box = { x: 100, y: 100, w: 400, h: 500 };

test('moving keeps the panel inside the window', () => {
  assert.deepEqual(moveBox(box, 50, -20, 1200, 800), { x: 150, y: 80, w: 400, h: 500 });
  assert.deepEqual(moveBox(box, -500, -500, 1200, 800), { x: 0, y: 0, w: 400, h: 500 });
  assert.deepEqual(moveBox(box, 2000, 2000, 1200, 800), { x: 800, y: 300, w: 400, h: 500 });
});

test('resizing from the right and bottom edges', () => {
  assert.deepEqual(resizeBox(box, 'se', 100, 50, 1200, 800), { x: 100, y: 100, w: 500, h: 550 });
  // Not past the window, and not smaller than the minimum.
  assert.deepEqual(resizeBox(box, 'e', 5000, 0, 1200, 800), { x: 100, y: 100, w: 1100, h: 500 });
  assert.deepEqual(resizeBox(box, 's', 0, -5000, 1200, 800), { x: 100, y: 100, w: 400, h: MIN_H });
});

test('resizing from the left and top edges keeps the other edges in place', () => {
  assert.deepEqual(resizeBox(box, 'nw', -50, -40, 1200, 800), { x: 50, y: 60, w: 450, h: 540 });
  const small = resizeBox(box, 'w', 1000, 0, 1200, 800);
  assert.equal(small.w, MIN_W);
  assert.equal(small.x + small.w, 500);
  assert.deepEqual(resizeBox(box, 'n', 0, -1000, 1200, 800), { x: 100, y: 0, w: 400, h: 600 });
});

test('a saved box that no longer fits a smaller window is pulled back in', () => {
  assert.deepEqual(clampBox({ x: 900, y: 700, w: 600, h: 900 }, 1000, 600), { x: 400, y: 0, w: 600, h: 600 });
  // A tiny window: the panel takes what there is.
  assert.deepEqual(clampBox(box, 200, 150), { x: 0, y: 0, w: 200, h: 150 });
});

test('the placement is remembered, and bad saved data is ignored', () => {
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  assert.deepEqual(loadPlacement(storage), { box: null, full: false });
  savePlacement({ box, full: true }, storage);
  assert.deepEqual(loadPlacement(storage), { box, full: true });
  store.set([...store.keys()][0], '{"box":{"x":"a"}}');
  assert.deepEqual(loadPlacement(storage), { box: null, full: false });
  store.set([...store.keys()][0], 'not json');
  assert.deepEqual(loadPlacement(storage), { box: null, full: false });
  assert.deepEqual(loadPlacement(undefined), { box: null, full: false });
});
