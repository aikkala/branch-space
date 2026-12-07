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

test("a chat moved by the person grows to the right by its console panel, staying on screen", async () => {
  const { withConsolesBox, CONSOLE_W, CONSOLE_GAP } = await import('../web/src/chatPlacement.js');
  const box = { x: 100, y: 50, w: 400, h: 500 };
  assert.deepEqual(withConsolesBox(box, 2000), { x: 100, y: 50, w: 400 + CONSOLE_GAP + CONSOLE_W, h: 500 });
  const right = withConsolesBox({ ...box, x: 1500 }, 2000);
  assert.equal(right.x + right.w <= 2000 - 8, true, 'moved left so the panel fits');
  const narrow = withConsolesBox({ ...box, x: 0 }, 600);
  assert.deepEqual([narrow.x, narrow.w], [0, 584], 'no wider than the area');
  assert.equal(withConsolesBox({ ...box, w: 900 }, 600).w, 900, 'never narrower than the chat itself');
});

test('dragging the line between the chat and its consoles keeps both sides usable', async () => {
  const { clampConsolesWidth, SPLIT_MIN, CONSOLE_GAP } = await import('../web/src/chatPlacement.js');
  assert.equal(clampConsolesWidth(500, 1000), 500);
  assert.equal(clampConsolesWidth(20, 1000), SPLIT_MIN, 'the consoles keep a usable width');
  assert.equal(clampConsolesWidth(5000, 1000), 1000 - CONSOLE_GAP - SPLIT_MIN, 'so does the chat');
  assert.equal(clampConsolesWidth(600, 414), 200, 'too narrow for both: they share equally');
});

test('the width chosen for the consoles is remembered, and can be forgotten', async () => {
  const { loadConsolesWidth, saveConsolesWidth } = await import('../web/src/chatPlacement.js');
  const data = new Map();
  const storage = { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: (k) => data.delete(k) };
  assert.equal(loadConsolesWidth(storage), null);
  saveConsolesWidth(520, storage);
  assert.equal(loadConsolesWidth(storage), 520);
  saveConsolesWidth(null, storage);
  assert.equal(loadConsolesWidth(storage), null);
  data.set('branch-space:chat-consoles-width', 'wide');
  assert.equal(loadConsolesWidth(storage), null);
});
