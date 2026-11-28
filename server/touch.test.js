// Run with: npm test — two-finger zoom on the branch picture and the phone's compact top bar (web/src/touch.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pinchView, phoneFolded, ZOOM, PHONE_QUERY, PHONE_WIDTH } from '../web/src/touch.js';
import { FOLD_ORDER } from '../web/src/topbarFit.js';

const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≈ ${b}`);
// Where a point of the picture is drawn on screen for a view.
const onScreen = (v, g) => ({ x: g.x * v.k + v.x, y: g.y * v.k + v.y });

test('fingers moving apart zoom in around the point between them', () => {
  const start = { x: 10, y: 20, k: 1 };
  const v = pinchView(start, { x: 100, y: 100 }, { x: 200, y: 100 }, { x: 50, y: 100 }, { x: 250, y: 100 });
  close(v.k, 2);
  // The picture's point that was under the middle (150, 100) is still there.
  const g = { x: (150 - start.x) / start.k, y: (100 - start.y) / start.k };
  const s = onScreen(v, g);
  close(s.x, 150);
  close(s.y, 100);
});

test('fingers moving together zoom out', () => {
  const v = pinchView({ x: 0, y: 0, k: 1 }, { x: 0, y: 0 }, { x: 200, y: 0 }, { x: 50, y: 0 }, { x: 150, y: 0 });
  close(v.k, 0.5);
});

test('two fingers moving together without spreading pan the picture', () => {
  const v = pinchView({ x: 5, y: 5, k: 1.5 }, { x: 100, y: 100 }, { x: 200, y: 200 }, { x: 130, y: 90 }, { x: 230, y: 190 });
  close(v.k, 1.5);
  close(v.x, 35);
  close(v.y, -5);
});

test('zoom stays within the same limits as the mouse wheel', () => {
  const tooFar = pinchView({ x: 0, y: 0, k: 2 }, { x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 0 }, { x: 500, y: 0 });
  assert.equal(tooFar.k, ZOOM.max);
  const tooSmall = pinchView({ x: 0, y: 0, k: 0.2 }, { x: 0, y: 0 }, { x: 500, y: 0 }, { x: 0, y: 0 }, { x: 10, y: 0 });
  assert.equal(tooSmall.k, ZOOM.min);
});

test('fingers on the same spot never divide by zero', () => {
  const v = pinchView({ x: 1, y: 2, k: 1 }, { x: 50, y: 50 }, { x: 50, y: 50 }, { x: 60, y: 50 }, { x: 60, y: 50 });
  assert.equal(v.k, 1);
  assert.ok(Number.isFinite(v.x) && Number.isFinite(v.y));
});

test('on a phone every button that may fold goes into More, Settings too', () => {
  const foldable = { suggest: true, latest: true, github: true, clear: true, myversion: true, usage: true, trying: true, settings: true };
  assert.deepEqual(phoneFolded(foldable, FOLD_ORDER), [...FOLD_ORDER, 'settings']);
});

test('on a phone a button that needs attention stays in the bar', () => {
  const foldable = { suggest: true, latest: true, github: false, clear: true, myversion: true, usage: false, trying: true, settings: true };
  const folded = phoneFolded(foldable, FOLD_ORDER);
  assert.ok(!folded.includes('github'));
  assert.ok(!folded.includes('usage'));
  assert.ok(folded.includes('settings'));
});

test('Settings folds only when the page says it may (only on a phone)', () => {
  assert.ok(!phoneFolded({ settings: false, suggest: true }, FOLD_ORDER).includes('settings'));
});

test('the phone width is the width at which the top bar already stacks', () => {
  assert.equal(PHONE_WIDTH, 640);
  assert.equal(PHONE_QUERY, '(max-width: 640px)');
});
