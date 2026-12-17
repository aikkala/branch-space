// Run with: npm test — checks when Code Space's info box folds to a tab, and what the tab says (web/src/codespaceInfo.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { INFO_START, INFO_UNFOLD_SHARE, infoZoom, infoOpen, infoFolded, infoTabText } from '../web/src/codespaceInfo.js';

const FOLD = 0.44;
const zoom = (s, ...ks) => ks.reduce((st, k) => infoZoom(st, k, FOLD), s);

test('the box is open when zoomed out and folds when zoomed in past the line', () => {
  let s = zoom(INFO_START, 0.1, 0.3);
  assert.equal(infoFolded(s, false), false);
  s = zoom(s, FOLD);
  assert.equal(infoFolded(s, false), true);
});

test('scrolling just around the line does not fold and unfold it', () => {
  const below = FOLD * (INFO_UNFOLD_SHARE + 0.05);
  const s = zoom(INFO_START, 0.5, below, 0.45, below);
  assert.equal(infoFolded(s, false), true);
});

test('opened from the tab, it stays open while zooming in and out above the line', () => {
  let s = infoOpen(zoom(INFO_START, 0.6), true);
  s = zoom(s, 1, 3, 0.5, 2);
  assert.equal(infoFolded(s, false), false);
});

test('closing it folds it again', () => {
  const s = infoOpen(infoOpen(zoom(INFO_START, 0.6), true), false);
  assert.equal(infoFolded(s, false), true);
});

test('zooming out and in again folds it once more', () => {
  let s = infoOpen(zoom(INFO_START, 0.6), true);
  s = zoom(s, 0.1);
  assert.equal(infoFolded(s, false), false);
  s = zoom(s, 0.6);
  assert.equal(infoFolded(s, false), true);
});

test('errors are never folded away', () => {
  assert.equal(infoFolded(zoom(INFO_START, 2), true), false);
});

test('nothing changes returns the same state, so the page does not redraw', () => {
  const s = zoom(INFO_START, 0.6);
  assert.equal(infoZoom(s, 0.9, FOLD), s);
  assert.equal(infoOpen(s, false), s);
});

test('the tab says how many files and how far the descriptions are', () => {
  const text = (c, f) => infoTabText(c, f).map((p) => p.text).join(' · ');
  assert.equal(text({ files: 12, described: 0, fresh: 0, stale: 0 }, false), '12 files · not described yet');
  assert.equal(text({ files: 1, described: 30, fresh: 30, stale: 0 }, true), '1 file · 30 descriptions up to date');
  const parts = infoTabText({ files: 40, described: 30, fresh: 27, stale: 3 }, true);
  assert.equal(parts.map((p) => p.text).join(' · '), '40 files · 27 descriptions up to date · 3 may be out of date');
  assert.equal(parts[2].stale, true);
  assert.equal(text(null, false), 'not described yet');
});

test('without descriptions the tab says where to add them, when the box behind it has the way', () => {
  const text = (c, f, can) => infoTabText(c, f, can).map((p) => p.text).join(' · ');
  assert.equal(text({ files: 2, described: 0, fresh: 0, stale: 0 }, false, true), '2 files · not described yet · click to add');
  assert.equal(text({ files: 2, described: 0, fresh: 0, stale: 0 }, false, false), '2 files · not described yet');
  assert.equal(text({ files: 2, described: 1, fresh: 1, stale: 0 }, true, true), '2 files · 1 description up to date');
});
