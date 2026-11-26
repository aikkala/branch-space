// Run with: npm test — which top-bar buttons fold into "More" so the branch picture's bar stays on one line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fitTopBar, sideWidth, planTopBar, modesFor, sideRoom, MORE } from '../web/src/topbarFit.js';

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
  assert.deepEqual(planTopBar({ ...base, inner: 1100, modes: modesFor(1140) }), { mode: 'two', folded: [] });
  // Windows up to 1000px never use three columns, and up to 640px each part gets its own line.
  assert.deepEqual(modesFor(1000), ['two', 'stacked']);
  assert.deepEqual(modesFor(640), ['stacked']);
  assert.equal(sideRoom('stacked', { inner: 600, middle: 200, gap: 16 }), 600);
  // Nothing fits anywhere: the last layout, with everything that can fold folded.
  assert.deepEqual(planTopBar({ ...base, inner: 300, modes: ['stacked'] }), { mode: 'stacked', folded: ['latest', 'clear', 'usage', 'trying'] });
});
