import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { parseReadmeArgs, frameStep, README_BRANCH } from '../scripts/readme-shot.mjs';

test('the README picture defaults to the dark theme at 1280x800, twice as sharp, over docs/images/branch-space.png', () => {
  const o = parseReadmeArgs([]);
  assert.equal(o.theme, 'space');
  assert.equal(o.width, 1280);
  assert.equal(o.height, 800);
  assert.equal(o.scale, 2);
  assert.equal(path.relative(path.resolve(import.meta.dirname, '..'), o.out), path.join('docs', 'images', 'branch-space.png'));
  assert.equal(README_BRANCH, 'feature/farewell');
});

test('reads its options and turns down mistakes', () => {
  const o = parseReadmeArgs(['--out', '/tmp/x.png', '--theme=jungle', '--scale', '1.5', '--width', '1400']);
  assert.equal(o.out, '/tmp/x.png');
  assert.equal(o.theme, 'jungle');
  assert.equal(o.scale, 1.5);
  assert.equal(o.width, 1400);
  assert.throws(() => parseReadmeArgs(['--theme', 'neon']), /no theme "neon"/);
  assert.throws(() => parseReadmeArgs(['--width', '12.5']), /not a usable width/);
  assert.throws(() => parseReadmeArgs(['--scale', '9']), /not a usable scale/);
  assert.throws(() => parseReadmeArgs(['--port', '9222']), /Unknown option --port/);
  assert.throws(() => parseReadmeArgs(['--out']), /needs a value/);
  assert.throws(() => parseReadmeArgs(['out.png']), /Unexpected/);
});

// Zooming by f about p moves a point c to p + (c - p) * f, as the page's wheel zoom does (onWheel in web/src/App.jsx).
const zoom = (box, { f, p }) => {
  const at = (x, y) => ({ x: p.x + (x - p.x) * f, y: p.y + (y - p.y) * f });
  const a = at(box.left, box.top);
  const b = at(box.right, box.bottom);
  return { left: a.x, top: a.y, right: b.x, bottom: b.y };
};

test('one zoom about the chosen point makes a small, off-centre picture fill the room and sit in its middle', () => {
  const room = { left: 16, top: 80, right: 880, bottom: 640 };
  const box = { left: 300, top: 300, right: 600, bottom: 400 }; // 3:1, so its width decides
  const step = frameStep(box, room);
  assert.equal(step.done, false);
  const after = zoom(box, step);
  assert.ok(Math.abs(after.left - room.left) < 1e-6 && Math.abs(after.right - room.right) < 1e-6, 'fills the room from side to side');
  assert.ok(after.top > room.top && after.bottom < room.bottom, 'stays inside it top to bottom');
  assert.ok(Math.abs((after.top + after.bottom) / 2 - (room.top + room.bottom) / 2) < 1e-6, 'in the middle top to bottom');
  assert.deepEqual(frameStep(after, room), { f: 1, p: null, done: true });
});

test('a picture too big for the room is zoomed out into it; the page\'s zoom limits are kept', () => {
  const room = { left: 0, top: 0, right: 800, bottom: 600 };
  const box = { left: -500, top: -100, right: 1500, bottom: 500 };
  const after = zoom(box, frameStep(box, room));
  assert.ok(Math.abs(after.right - after.left - 800) < 1e-6);
  // At zoom 0.2, the page goes no further out than 0.15 (ZOOM in web/src/touch.js).
  assert.ok(Math.abs(frameStep(box, room, { k: 0.2 }).f - 0.75) < 1e-9);
  assert.equal(frameStep({ left: 0, top: 0, right: 10, bottom: 10 }, room, { k: 2 }).f, 1.5);
});

test('a picture of the right size but in the wrong place asks to be moved some other way', () => {
  const room = { left: 0, top: 0, right: 800, bottom: 600 };
  assert.deepEqual(frameStep({ left: 100, top: 0, right: 900, bottom: 300 }, room), { f: null, p: null, done: false });
});
