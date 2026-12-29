// Run with: npm test — two-finger zoom on the branch picture and the phone's compact top bar (web/src/touch.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { pinchView, phoneFolded, phoneCodeArea, ZOOM, PHONE_QUERY, PHONE_WIDTH, PHONE_CODE_SHEET } from '../web/src/touch.js';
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
  const foldable = { suggest: true, latest: true, github: true, clear: true, myversion: true, usage: true, discard: true, settings: true };
  assert.deepEqual(phoneFolded(foldable, FOLD_ORDER), [...FOLD_ORDER, 'settings']);
});

test('on a phone Code Space is in More (its edge button is out of a finger\'s reach)', () => {
  const foldable = { suggest: true, codespace: true, settings: true };
  assert.deepEqual(phoneFolded(foldable, FOLD_ORDER), ['suggest', 'codespace', 'settings']);
  assert.ok(!phoneFolded({ codespace: false }, FOLD_ORDER).includes('codespace'));
});

test('on a phone a button that needs attention stays in the bar', () => {
  const foldable = { suggest: true, latest: true, github: false, clear: true, myversion: true, usage: false, discard: true, settings: true };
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
  assert.ok(PHONE_QUERY.startsWith('(max-width: 640px), '));
});

test('a phone turned sideways (a short touch screen) counts as a phone, a short window with a mouse does not', () => {
  assert.equal(PHONE_QUERY, '(max-width: 640px), (pointer: coarse) and (max-height: 500px), (pointer: coarse) and (hover: none) and (max-width: 900px)');
  assert.ok(PHONE_QUERY.includes('(pointer: coarse) and (hover: none) and (max-width: 900px)'), 'a big phone, or "desktop site" width, counts too');
  assert.ok(!PHONE_QUERY.includes('hover: hover'), 'a computer or tablet with a mouse is not a phone')
});

test('styles.css uses the same rule for phones as the page does', () => {
  const css = fs.readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8');
  assert.ok(css.includes(`@media ${PHONE_QUERY} {`));
  assert.ok(!css.includes('@media (max-width: 640px) {'), 'every phone rule uses the full phone query');
});

test('on a phone Code Space fits its picture under its bar, and above its panel while that is open', () => {
  const size = { width: 390, height: 844 };
  assert.deepEqual(phoneCodeArea(size, 170, false), { left: 0, top: 170, width: 390, height: 674 });
  const withPanel = phoneCodeArea(size, 170, true);
  assert.equal(withPanel.top, 170);
  assert.ok(Math.abs(withPanel.top + withPanel.height - 844 * (1 - PHONE_CODE_SHEET)) < 0.01);
  // never smaller than something to fly to, even in landscape with the panel open
  assert.equal(phoneCodeArea({ width: 844, height: 390 }, 200, true).height, 100);
});

test('a phone turned sideways is a short, wide touch screen, matching the CSS', async () => {
  const { SIDEWAYS_QUERY } = await import('../web/src/touch.js');
  assert.equal(SIDEWAYS_QUERY, '(pointer: coarse) and (max-height: 500px) and (min-width: 641px)');
});

test('on a phone PRs & issues and the queue go into More too; chat and Console are never in the list', () => {
  const folded = phoneFolded({ prs: true, queue: true, suggest: true, settings: true }, FOLD_ORDER);
  assert.deepEqual(folded, ['suggest', 'prs', 'queue', 'settings']);
  assert.ok(!folded.includes('chat') && !folded.includes('console') && !folded.includes('send'));
});

test('on a phone "Check GitHub now" stays in the bar when the check failed, PRs & issues still folds', () => {
  const folded = phoneFolded({ github: false, prs: true, queue: true }, FOLD_ORDER);
  assert.ok(!folded.includes('github'));
  assert.ok(folded.includes('prs'));
});

test('the phone Console label counts jobs once and leaves out zero parts', async () => {
  const { consoleWork, consoleWorkLabel, consoleWorkTitle } = await import('../web/src/consoleTabs.js');
  const tabs = [{ runs: ['a', 'b'] }];
  const jobs = [
    { id: 'a', status: 'running' },
    { id: 'b', status: 'done' },
    { id: 'q1', status: 'running', queue: true },
    { id: 'a2', status: 'running', queue: true }, // not in a tab, run from the queue
    { id: 'w1', status: 'queued', queue: true },
    { id: 'w2', status: 'queued', queue: true },
  ];
  const w = consoleWork(tabs, jobs);
  assert.deepEqual(w, { running: 3, queued: 2, outside: 1 });
  // A queued command that runs in a Console tab is counted once.
  assert.equal(consoleWork([{ runs: ['q1'] }], [{ id: 'q1', status: 'running', queue: true }]).running, 1);
  assert.equal(consoleWorkLabel({ running: 1, queued: 2 }), 'Console · 1 running · 2 queued');
  assert.equal(consoleWorkLabel({ running: 0, queued: 2 }), 'Console · 2 queued');
  assert.equal(consoleWorkLabel({ running: 1, queued: 0 }), 'Console · 1 running');
  assert.equal(consoleWorkLabel({ running: 0, queued: 0 }), 'Console');
  assert.equal(consoleWorkTitle({ running: 1, queued: 2 }), 'One job runs in the Console now, and 2 jobs wait in the queue.');
  assert.equal(consoleWorkTitle({ running: 0, queued: 1 }), 'One job waits in the queue.');
  assert.equal(consoleWorkTitle({ running: 0, queued: 0 }), '');
  // (Jobs started outside the queue are counted too, and said apart, as the queue's own count leaves them out.)
  assert.equal(consoleWorkTitle({ running: 4, queued: 1, outside: 1 }), '4 jobs run in the Console now (1 of them outside the queue), and one job waits in the queue.');
});

test('notes in the picture say "tap for details" on a touch screen and "click for details" with a mouse', async () => {
  const { detailsHint, TOUCH_QUERY } = await import('../web/src/touch.js');
  assert.equal(detailsHint(true), 'tap for details');
  assert.equal(detailsHint(false), 'click for details');
  assert.equal(detailsHint(), 'click for details', 'no page to ask (as here): the mouse wording');
  const before = globalThis.matchMedia;
  try {
    globalThis.matchMedia = (q) => ({ matches: q === TOUCH_QUERY });
    assert.equal(detailsHint(), 'tap for details');
    const { prClashText, unfinishedSubText } = await import('../web/src/branchLabel.js');
    assert.equal(prClashText({ number: 3, against: 'main' }), 'PR #3 clashes with main — tap for details');
    assert.equal(unfinishedSubText({ text: 'Out of usage · resets 9 PM' }), 'Out of usage · resets 9 PM — tap for details');
  } finally {
    globalThis.matchMedia = before;
  }
});

test('hints written for a mouse say tap, double-tap and pinch on a touch screen, and stay as they are with a mouse', async () => {
  const { tapWords } = await import('../web/src/touch.js');
  const hint = 'Point at a box to see what is behind it; click a box to fly into it. Scroll to zoom. Double-click one to see it.';
  assert.equal(tapWords(hint, false), hint);
  assert.equal(tapWords(hint, true), 'Press and hold a box to see what is behind it; tap a box to fly into it. Pinch to zoom. Double-tap one to see it.');
  assert.equal(tapWords('Click a file, class or function to read about it.', true), 'Tap a file, class or function to read about it.');
  // Code Space's hints go through it, and the review, workflow and uncommitted-changes hints don't say "click" at all.
  const read = (f) => fs.readFileSync(new URL(`../web/src/${f}`, import.meta.url), 'utf8');
  assert.match(read('CodeSpace.jsx'), /\{tapWords\(loading \? 'Loading…'/);
  assert.match(read('ReviewView.jsx'), /Open any file, class or function to see what changed in it\./);
  assert.match(read('WorkflowTour.jsx'), /Pick a step to see what changed in its code\./);
  assert.match(read('UnsavedChanges.jsx'), /Pick a file to see its diff\./);
  assert.doesNotMatch(read('unsavedChanges.js'), /Click a file/);
});

test('"Go to…" is not one of the phone\'s extra folds: it is in "More" at every width (ALWAYS_FOLDED)', async () => {
  const { PHONE_EXTRA_FOLD } = await import('../web/src/touch.js');
  assert.ok(!PHONE_EXTRA_FOLD.includes('goto'));
});
