// Run with: npm test
// The Console's split view (web/src/consoleSplit.js): which tab shows in which half, the active half, closing, splitting
// and unsplitting, what is remembered in the browser, and the halves' sizes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  activate, clampShare, DIVIDER, drawnLayout, halfTab, isSplit, keyShare, KEY_STEP, loadSplit, marks, MIN_HALF, oneView, saveSplit, setShare,
  settle, setView, showTab, shownHalves, split, unsplit,
} from '../web/src/consoleSplit.js';

const tab = (n, more = {}) => ({ id: `t${n}`, n, runs: [], ...more });
const tabs = [tab(1), tab(2), tab(3), tab(4)];
const closed = (list, ...ns) => list.map((t) => (ns.includes(t.n) ? { ...t, closed: true } : t));
const on = (s) => s.halves.map((h) => h.tab);
const activeTab = (s) => s.halves.find((h) => h.key === s.active).tab;
/** Tab 1 in the first half, tab 4 in the second, which is the active one. */
const halves = () => split(showTab(oneView(), 't1', tabs), 'side', tabs);
const memory = () => {
  const kept = new Map();
  return { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v) };
};

test('one view shows the newest tab until another is picked', () => {
  const s = oneView();
  assert.equal(isSplit(s), false);
  assert.equal(halfTab(s, s.halves[0], tabs).id, 't4');
  assert.equal(marks(showTab(s, 't2', tabs), tabs).active, 't2');
  assert.equal(halfTab(s, s.halves[0], []), null);
});

test('splitting keeps the tab in the first half; the second becomes active with another open tab', () => {
  const one = showTab(oneView(), 't2', tabs);
  const s = split(one, 'stack', tabs);
  assert.deepEqual(on(s), ['t2', 't4']);
  assert.equal(activeTab(s), 't4');
  assert.equal(s.layout, 'stack');
  assert.equal(s.halves[0].key, one.halves[0].key, 'the first half stays the one it was');
  assert.deepEqual(on(split(oneView(), 'side', tabs)), ['t4', 't3'], 'the newest tab was on show');
  assert.deepEqual(on(split(oneView(), 'side', closed(tabs, 2, 3, 4))), ['t1', null], 'no other open tab: nothing yet');
});

test('switching the layout changes nothing else, and there are never more than two halves', () => {
  const s = split(halves(), 'stack', tabs);
  assert.deepEqual(s, { ...halves(), layout: 'stack' });
  assert.equal(split(s, 'stack', tabs), s);
});

test('a tab shows in the active half; one on show in the other half makes that half active instead', () => {
  let s = showTab(halves(), 't2', tabs);
  assert.deepEqual([on(s), activeTab(s)], [['t1', 't2'], 't2']);
  s = showTab(s, 't1', tabs);
  assert.deepEqual([on(s), activeTab(s)], [['t1', 't2'], 't1'], 'not shown twice');
  s = showTab(s, 't3', tabs);
  assert.deepEqual(on(s), ['t3', 't2']);
});

test('New job and the closed list open in the active half and leave the other alone', () => {
  let s = setView(halves(), 'new');
  assert.deepEqual(s.halves.map((h) => h.view), ['tab', 'new']);
  assert.deepEqual(marks(s, tabs), { active: null, other: 't1' }, 'the tab under the form is not on show');
  s = activate(s, 'a');
  assert.deepEqual(s.halves.map((h) => h.view), ['tab', 'new'], 'going to the other half keeps the form');
  // A tab lying under the other half's form moves here; the form stays, over the tab that was here.
  s = showTab(s, 't4', tabs);
  assert.deepEqual([on(s), s.halves.map((h) => h.view)], [['t4', 't1'], ['tab', 'new']]);
});

test('a job just started shows in the half it was started from, once the page has its tab', () => {
  let s = activate(setView(halves(), 'new'), 'a');
  s = showTab(setView(s, 'tab', 'b'), 't5', tabs, 'b');
  assert.deepEqual(on(s), ['t1', 't4'], 'not there yet');
  assert.equal(settle(s, tabs), s);
  const more = [...tabs, tab(5)];
  s = settle(s, more);
  assert.deepEqual([on(s), s.active, s.wait], [['t1', 't5'], 'b', null]);
  assert.equal(settle(s, more), s);
  // One opened again from the closed list: still closed on the page for a moment, which must not end the split.
  const shut = closed(tabs, 2);
  const waiting = showTab(halves(), 't2', shut);
  assert.equal(isSplit(settle(waiting, shut)), true);
  assert.deepEqual(on(settle(waiting, tabs)), ['t1', 't2']);
});

test('closing a tab on show goes back to one view with the other tab, also the active one, also both', () => {
  const s = halves();
  assert.deepEqual(on(settle(s, closed(tabs, 4))), ['t1']);
  const other = settle(s, closed(tabs, 1));
  assert.deepEqual([on(other), other.active, other.halves[0].key], [['t4'], 'b', 'b']);
  assert.deepEqual(on(settle(s, tabs.slice(0, 3))), ['t1'], 'removed for good');
  const none = settle(s, closed(tabs, 1, 4));
  assert.equal(isSplit(none), false);
  assert.equal(halfTab(none, none.halves[0], closed(tabs, 1, 4)).id, 't3');
  assert.equal(settle(s, closed(tabs, 2, 3)), s, 'closing others changes nothing');
  // Under the New job form the tab wasn't on show: the form stays.
  const form = settle(setView(s, 'new'), closed(tabs, 4));
  assert.deepEqual([on(form), form.halves[1].view], [['t1', null], 'new']);
  // Split again afterwards: the new half gets a key of its own.
  assert.deepEqual(split(other, 'side', closed(tabs, 1)).halves.map((h) => h.key), ['b', 'a']);
});

test('Unsplit keeps the active half\'s tab, or the other\'s while nothing is in the active one', () => {
  assert.deepEqual(on(unsplit(halves())), ['t4']);
  assert.deepEqual(on(unsplit(activate(halves(), 'a'))), ['t1']);
  const only = [tab(1)];
  assert.deepEqual(on(unsplit(split(oneView(), 'side', only))), ['t1']);
  assert.equal(unsplit(oneView()).halves.length, 1);
});

test('the row marks both tabs on show, the active half\'s apart', () => {
  assert.deepEqual(marks(halves(), tabs), { active: 't4', other: 't1' });
  assert.deepEqual(marks(activate(halves(), 'a'), tabs), { active: 't1', other: 't4' });
});

test('on a phone or narrow page only the active half shows, and the split is kept', () => {
  const s = halves();
  assert.deepEqual(shownHalves(s, true).map((h) => h.tab), ['t4']);
  assert.deepEqual(marks(s, tabs, true), { active: 't4', other: null });
  assert.equal(shownHalves(s, false).length, 2);
  // With nothing in the active half yet, the other one shows rather than a hint.
  const only = [tab(1)];
  const hint = split(oneView(), 'side', only);
  assert.deepEqual(shownHalves(hint, true).map((h) => h.tab), ['t1']);
  assert.deepEqual(marks(hint, only, true), { active: 't1', other: null });
});

test('side by side shows top and bottom while the Console is too narrow, without forgetting the choice', () => {
  const s = halves();
  const least = 2 * MIN_HALF.side + DIVIDER;
  assert.equal(drawnLayout(s, least), 'side');
  assert.equal(drawnLayout(s, least - 1), 'stack');
  assert.equal(drawnLayout(s, 0), 'side', 'not measured yet');
  assert.equal(drawnLayout({ ...s, layout: 'stack' }, 2000), 'stack');
  assert.equal(s.layout, 'side');
});

test('the divider leaves each half its least size, and moves with the arrow keys of its direction', () => {
  assert.equal(clampShare(0, 1010, 280), 0.28);
  assert.equal(clampShare(1, 1010, 280), 0.72);
  assert.equal(clampShare(0.4, 1010, 280), 0.4);
  assert.equal(clampShare(0.2, 200, 140), 0.5, 'no room for both: even');
  assert.equal(clampShare(0.2, 0, 140), 0.2, 'not measured yet');
  const step = KEY_STEP / 1000;
  assert.equal(keyShare(0.5, 'ArrowRight', 'side', 1010), 0.5 + step);
  assert.equal(keyShare(0.5, 'ArrowLeft', 'side', 1010), 0.5 - step);
  assert.equal(keyShare(0.5, 'ArrowUp', 'side', 1010), null);
  assert.equal(keyShare(0.5, 'ArrowDown', 'stack', 1010), 0.5 + step);
  assert.equal(keyShare(0.5, 'Home', 'stack', 1010), 0.14);
  const s = setShare(halves(), 'stack', 0.3);
  assert.deepEqual(s.sizes, { side: 0.5, stack: 0.3 });
});

test('the split, its layout, the divider and the tabs are remembered per project', () => {
  const storage = memory();
  const s = activate(setShare(split(halves(), 'stack', tabs), 'stack', 0.3), 'a');
  saveSplit('one', s, storage);
  const back = loadSplit('one', storage);
  assert.deepEqual([on(back), activeTab(back), back.layout, back.sizes], [['t1', 't4'], 't1', 'stack', { side: 0.5, stack: 0.3 }]);
  assert.equal(settle(back, tabs), back);
  assert.deepEqual(loadSplit('two', storage), oneView());
  // Tabs gone in the meantime.
  assert.deepEqual(on(settle(back, closed(tabs, 1))), ['t4']);
  assert.equal(isSplit(settle(back, [tab(9)])), false);
});

test('what can\'t be read from the browser gives one view', () => {
  const holding = (text) => ({ getItem: () => text });
  for (const text of [null, '{', '7', '{}', '{"tabs":7}']) assert.deepEqual(loadSplit('p', holding(text)), oneView(), String(text));
  const odd = loadSplit('p', holding('{"tabs":["t1","t2","t3"],"layout":"round","active":9,"sizes":{"side":7}}'));
  assert.deepEqual([on(odd), odd.active, odd.layout, odd.sizes.side], [['t1', 't2'], 'a', 'side', 0.5]);
  assert.equal(isSplit(loadSplit('p', holding('{"tabs":["t1","t1"]}'))), false);
  assert.deepEqual(loadSplit('p', { getItem() { throw new Error('refused'); } }), oneView());
  assert.doesNotThrow(() => saveSplit('p', oneView(), { setItem() { throw new Error('refused'); } }));
});

test('the page keeps each half as it is, whatever the layout, and lets only the active one take the typing', () => {
  const read = (name) => readFileSync(new URL(`../web/src/${name}`, import.meta.url), 'utf8');
  const page = read('Console.jsx');
  assert.match(page, /key=\{h\.key\}/, 'a half keeps its output and what was typed');
  assert.match(page, /onPointerDownCapture=\{use\} onFocusCapture=\{use\}/);
  assert.match(page, /\{!one && [^]{0,80}<SplitButton/, 'no Split on a phone or narrow page');
  assert.match(read('ConsoleWindow.jsx'), /one=\{small\}/);
  assert.match(read('JobCard.jsx'), /closest\('\.console-half\.other'\)\) return true/);
});
