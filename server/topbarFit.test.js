// Run with: npm test — which top-bar buttons fold into "More" so the branch picture's bar stays on one line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fitTopBar, sideWidth, planTopBar, modesFor, sideRoom, MORE, MODES, logoOnly, arrangement } from '../web/src/topbarFit.js';

const item = (key, width, foldable = true) => ({ key, width, foldable });

const left = (avail) => ({
  avail, itemGap: 6, groupGap: 16,
  groups: [[item('title', 200, false)], [item('clear', 100), item('trying', 150)]],
});
const right = (avail, { latest = 80, usage = 90, settings = 70, more = 60, update = 0 } = {}) => ({
  avail, itemGap: 6, groupGap: 21,
  groups: [
    [item('github', 0), item('latest', latest)],
    [item('myversion', 0), item('suggest', 0), item('update', update, false)],
    [item('usage', usage), item('settings', settings, false), item(MORE, more, false)],
  ],
});

test('a side is as wide as its buttons and the gaps between them, skipping empty ones', () => {
  assert.equal(sideWidth(left(1000), new Set()), 200 + 16 + 100 + 6 + 150);
  assert.equal(sideWidth(left(1000), new Set(['clear'])), 200 + 16 + 150);
  assert.equal(sideWidth(left(1000), new Set(['clear', 'trying'])), 200);
  // "More" counts only while something is folded into it; empty groups take no gap.
  assert.equal(sideWidth(right(1000), new Set()), 80 + 21 + 90 + 6 + 70);
  assert.equal(sideWidth(right(1000), new Set(['latest'])), 90 + 6 + 70 + 6 + 60);
});

test('nothing folds when everything fits', () => {
  assert.deepEqual(fitTopBar([left(1000), right(1000)]), []);
});

test('buttons fold in order until the side fits, counting the "More" button they need', () => {
  // Right needs 267; with 250 "Get latest" folds, but then More (60) is added: 90+6+70+6+60 = 232 fits.
  assert.deepEqual(fitTopBar([left(1000), right(250)]), ['latest']);
  // With 200, usage has to go too: 70 + 6 + 60 = 136.
  assert.deepEqual(fitTopBar([left(1000), right(200)]), ['latest', 'usage']);
});

test('a crowded left side folds its own buttons, and "More" then appears on the right', () => {
  assert.deepEqual(fitTopBar([left(400), right(1000)]), ['clear']);
  assert.deepEqual(fitTopBar([left(250), right(1000)]), ['clear', 'trying']);
});

test('buttons that need attention never fold, even when the bar is too narrow', () => {
  const r = right(100, { update: 120 });
  assert.deepEqual(fitTopBar([left(1000), r]), ['latest', 'usage']);
  const notFoldable = right(100);
  notFoldable.groups[0][1].foldable = false; // "Get latest" showing a sync error
  assert.deepEqual(fitTopBar([left(1000), notFoldable]), ['usage']);
});

test('a side that fits keeps its buttons while the other side folds', () => {
  assert.deepEqual(fitTopBar([left(1000), right(240)]), ['latest']);
  assert.deepEqual(fitTopBar([left(380), right(1000)]), ['clear']);
});

test('the middle pair keeps the middle when folding is enough, and moves down only when it is not', () => {
  const sides = [left(0), right(0, { update: 250 })].map(({ avail, ...s }) => s);
  const base = { inner: 1200, middle: 260, gap: 16, sides };
  // Wide: each side has (1200 - 260 - 32) / 2 = 454; the right needs 80+21+250+21+90+6+70 = 538, so it folds
  // "Get latest" and the usage (250+21+70+6+60 = 407 with "More"); the left (472) folds "Clear merged".
  assert.deepEqual(planTopBar({ ...base, modes: modesFor(1240) }), { mode: 'wide', folded: ['latest', 'clear', 'usage'] });
  // Narrower: even with all it can fold the right needs 407, more than the 404 it has, so the middle pair moves down
  // to a line of its own, and then each side has (1100 - 16) / 2 = 542: room for everything.
  assert.deepEqual(planTopBar({ ...base, inner: 1100, modes: ['wide', 'two', 'stacked'] }), { mode: 'two', folded: [] });
  // Up to 640px each part gets its own line.
  assert.deepEqual(modesFor(640), ['stacked', 'stacked-logo']);
  assert.equal(sideRoom('stacked', { inner: 600, middle: 200, gap: 16 }), 600);
  // Nothing fits anywhere: the last layout, with everything that can fold folded.
  assert.deepEqual(planTopBar({ ...base, inner: 300, modes: ['stacked'] }), { mode: 'stacked', folded: ['latest', 'clear', 'usage', 'trying'] });
});

test('any window wider than a phone tries one row first, then one row with only the logo, then two rows, then stacked', () => {
  assert.deepEqual(MODES, ['wide', 'wide-logo', 'two', 'two-logo', 'stacked', 'stacked-logo']);
  assert.deepEqual(MODES.map(arrangement), ['wide', 'wide', 'two', 'two', 'stacked', 'stacked']);
  assert.deepEqual(MODES.map(logoOnly), [false, true, false, true, false, true]);
  for (const width of [700, 800, 900, 960, 1000, 1400]) assert.deepEqual(modesFor(width), MODES);
  assert.deepEqual(modesFor(641), MODES);
  assert.equal(sideRoom('wide-logo', { inner: 900, middle: 300, gap: 16 }), sideRoom('wide', { inner: 900, middle: 300, gap: 16 }));
});

// About half of a 1920px screen: a 960px window, 940px inside its padding, with PRs & issues, the chat and the Console
// (300px) in the middle: each side has (940 - 300 - 32) / 2 = 304px in one row.
const halfScreen = (title, { titleBare = 40, update = 0 } = {}) => ({
  modes: modesFor(960), inner: 940, middle: 300, gap: 16,
  sides: [
    { itemGap: 6, groupGap: 16, groups: [[{ key: 'title', width: title, bare: titleBare, foldable: false }], [item('clear', 100), item('trying', 0)]] },
    { itemGap: 6, groupGap: 21, groups: [[item('github', 0), item('latest', 80)], [item('myversion', 0), item('suggest', 0), item('update', update, false)], [item('usage', 90), item('settings', 70, false), item(MORE, 60, false)]] },
  ],
});

test('at half a screen the bar keeps one row when it fits, folding buttons as before', () => {
  // Left: 180 + 16 + 100 = 296 fits 304; right: 80 + 21 + 90 + 6 + 70 = 267 fits. Nothing folds.
  assert.deepEqual(planTopBar(halfScreen(180)), { mode: 'wide', folded: [] });
  // A longer project name: "Clear merged" folds into "More" and the row still holds the full title; the "More" button
  // that brings to the right (333 > 304) folds "Get latest" there too.
  assert.deepEqual(planTopBar(halfScreen(250)), { mode: 'wide', folded: ['latest', 'clear'] });
});

test('a title too wide for one row first loses its wording, keeping the logo', () => {
  // 330 can't fit 304 even with everything folded, but without "Branch Space" it is 180: 180 + 16 + 100 = 296.
  assert.deepEqual(planTopBar(halfScreen(330, { titleBare: 180 })), { mode: 'wide-logo', folded: [] });
  assert.deepEqual(planTopBar(halfScreen(330, { titleBare: 290 })), { mode: 'wide-logo', folded: ['latest', 'clear'] });
});

test('when even the logo alone does not fit, the bar falls back to two rows, then stacked', () => {
  // Two rows give each side (940 - 16) / 2 = 462.
  assert.deepEqual(planTopBar(halfScreen(340, { titleBare: 310 })), { mode: 'two', folded: [] });
  // A button that can't fold (an update waiting, 250px) makes the right side too wide for one row as well; in two
  // rows the right side still folds what it must (538 > 462).
  assert.deepEqual(planTopBar(halfScreen(180, { update: 250 })), { mode: 'two', folded: ['latest', 'usage'] });
  // A long project name that two rows hold only without "Branch Space": two rows with only the logo, not three rows.
  assert.deepEqual(planTopBar(halfScreen(540, { titleBare: 420 })), { mode: 'two-logo', folded: ['clear'] });
  assert.deepEqual(planTopBar(halfScreen(470, { titleBare: 330 })), { mode: 'two-logo', folded: [] });
  // Wider than two rows allow even then: stacked, where each part has the whole 940, with the full title if it fits.
  assert.deepEqual(planTopBar(halfScreen(600, { titleBare: 490 })), { mode: 'stacked', folded: [] });
  assert.deepEqual(planTopBar(halfScreen(1000, { titleBare: 700 })), { mode: 'stacked-logo', folded: [] });
});

test('a title with no bare width keeps its full width in the logo-only row', () => {
  const plan = halfScreen(330);
  delete plan.sides[0].groups[0][0].bare;
  assert.deepEqual(planTopBar(plan), { mode: 'two', folded: [] });
});
