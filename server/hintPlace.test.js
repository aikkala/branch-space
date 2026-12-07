import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { placeHint } from '../web/src/hintPlace.js';

const box = (left, top, width, height) => ({ left, top, right: left + width, bottom: top + height });

// An 820 × 1180 tablet: the picture fills it below the 56px top bar.
const stage = box(0, 56, 820, 1124);
const W = 820, H = 1180;
const hintW = 560, hintH = 34;
const hint = box((W - hintW) / 2, H - 24 - hintH, hintW, hintH); // bottom middle, 24px up
const key = box(16, H - 62 - 70, 420, 70);        // colour key: bottom-left, 62px up
const dock = box(16, H - 16 - 44, 240, 44);       // "Tasks" and "＋ New task", 16px up (touch-sized)

test('on a tablet the hint moves up above the colour key and the New task button', () => {
  const { lift, hidden } = placeHint(hint, [key, dock], stage);
  assert.ok(!hidden);
  assert.ok(lift > 0);
  const raised = { ...hint, top: hint.top - lift, bottom: hint.bottom - lift };
  assert.ok(raised.bottom <= key.top - 8, 'clear of the key');
  assert.ok(raised.bottom <= dock.top - 8, 'clear of the dock');
});

test('on a wide window nothing is in the way, so the hint stays put', () => {
  const W2 = 1600;
  const wide = box((W2 - hintW) / 2, H - 24 - hintH, hintW, hintH);
  assert.deepEqual(placeHint(wide, [key, dock], box(0, 56, W2, 1124)), { lift: 0 });
});

test('the hint hides when moving it up would take it past the lower half of the picture', () => {
  const tallList = box(16, 300, 380, H - 316); // the task list open, nearly as tall as the window
  assert.deepEqual(placeHint(hint, [tallList], stage), { hidden: true });
});

test('hidden or empty boxes (a key hidden by CSS) are ignored', () => {
  assert.deepEqual(placeHint(hint, [box(0, 0, 0, 0)], stage), { lift: 0 });
});

test('a raised hint meeting a taller box beside it is raised again', () => {
  const low = box(100, H - 60, 100, 40);
  const tall = box(250, H - 140, 100, 90);
  const { lift } = placeHint(hint, [low, tall], stage);
  assert.ok(hint.bottom - lift <= tall.top - 8);
});

test('the hint is drawn by PictureHint and stays on one line while there is room', () => {
  const app = readFileSync(new URL('../web/src/App.jsx', import.meta.url), 'utf8');
  assert.match(app, /<PictureHint[^>]*>Click a commit dot/);
  const css = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8');
  const rule = css.match(/\n\.hint \{[^}]*\}/)[0];
  assert.match(rule, /width: max-content/);
  assert.match(rule, /var\(--hint-lift/);
});
