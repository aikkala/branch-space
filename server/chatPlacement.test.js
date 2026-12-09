// Run with: npm test — the chat panel can be moved, resized and made full screen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clampBox, moveBox, resizeBox, loadPlacement, savePlacement, loadBox, saveBox, MIN_W, MIN_H } from '../web/src/chatPlacement.js';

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

// Other windows (Window.jsx) use the same sums with their own smallest size.
test('other windows can be smaller than the chat, and still stay inside the window', () => {
  const min = { w: 260, h: 140 };
  assert.deepEqual(resizeBox(box, 's', 0, -5000, 1200, 800, min), { x: 100, y: 100, w: 400, h: 140 });
  assert.deepEqual(resizeBox(box, 'nw', 5000, 5000, 1200, 800, min), { x: 240, y: 460, w: 260, h: 140 });
  assert.deepEqual(moveBox(box, 2000, 0, 1200, 800, min), { x: 800, y: 100, w: 400, h: 500 });
  assert.deepEqual(clampBox({ x: 0, y: 0, w: 100, h: 50 }, 1200, 800, min), { x: 0, y: 0, w: 260, h: 140 });
});

test("each window's place is remembered under its own name, and putting it back forgets it", () => {
  const data = new Map();
  const storage = { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: (k) => data.delete(k) };
  assert.equal(loadBox('side-panel', storage), null);
  saveBox('side-panel', box, storage);
  assert.deepEqual(loadBox('side-panel', storage), box);
  assert.equal(loadBox('tasks', storage), null);
  saveBox('side-panel', null, storage);
  assert.equal(loadBox('side-panel', storage), null);
  data.set('branch-space:window:tasks', '{"x":1}');
  assert.equal(loadBox('tasks', storage), null);
  data.set('branch-space:window:tasks', 'not json');
  assert.equal(loadBox('tasks', storage), null);
});

// The Console is a window of its own (ConsoleWindow.jsx): with no place of its own yet, it goes beside the open chat.
test('the Console window goes on the right of the docked chat, as high as it, without covering it', async () => {
  const { besideChatBox, CONSOLE_W, CONSOLE_GAP } = await import('../web/src/chatPlacement.js');
  const docked = { x: 16, y: 56, w: 380, h: 700 };
  const box = besideChatBox(docked, 1600, 772);
  assert.deepEqual(box, { x: 16 + 380 + CONSOLE_GAP, y: 56, w: CONSOLE_W, h: 700 });
  assert.ok(box.x >= docked.x + docked.w, 'starts right of the chat');
});

test('with less room on the right the Console gets narrower, then goes on the left of the chat', async () => {
  const { besideChatBox, CONSOLE_GAP, CONSOLE_MIN_BESIDE } = await import('../web/src/chatPlacement.js');
  const chat = { x: 16, y: 56, w: 380, h: 600 };
  // 1000 wide: 1000 - 8 - (396 + 12) = 584 left over on the right.
  assert.deepEqual(besideChatBox(chat, 1000, 700), { x: 396 + CONSOLE_GAP, y: 56, w: 584, h: 600 });
  // A chat moved to the right edge: the Console goes on its left instead, ending before the chat starts.
  const moved = { x: 1100, y: 80, w: 400, h: 500 };
  const left = besideChatBox(moved, 1500, 800);
  assert.equal(left.x + left.w, 1100 - CONSOLE_GAP);
  assert.ok(left.w >= CONSOLE_MIN_BESIDE);
  assert.deepEqual([left.y, left.h], [80, 500]);
});

test('without room beside the chat (or without a chat) the Console keeps its usual place', async () => {
  const { besideChatBox } = await import('../web/src/chatPlacement.js');
  assert.equal(besideChatBox({ x: 16, y: 56, w: 380, h: 600 }, 760, 700), null, 'a narrow screen');
  assert.equal(besideChatBox({ x: 0, y: 0, w: 1200, h: 800 }, 1200, 800), null, 'a chat filling the window');
  assert.equal(besideChatBox(null, 1200, 800), null);
  assert.equal(besideChatBox({ x: 16, y: 56, w: 380, h: 600 }, 0, 0), null, 'not measured yet');
});

test('the Console beside a chat taller than the window stays inside it', async () => {
  const { besideChatBox } = await import('../web/src/chatPlacement.js');
  const box = besideChatBox({ x: 16, y: 700, w: 380, h: 900 }, 1600, 800);
  assert.ok(box.y >= 0 && box.y + box.h <= 800, JSON.stringify(box));
});
