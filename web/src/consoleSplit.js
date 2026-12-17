// The Console's split view (see Console.jsx): two of its tabs on show at once, side by side or top and bottom. This is
// the plain part of it: which tab shows in which half, which half is the active one, and how big the halves are. It is
// kept in the browser, per project (not on the server, as it depends on how big the screen is).
//
// The state is { halves, active, layout, sizes, wait }:
// - `halves`: one (not split) or two, each { key, tab, view }. `key` ('a' or 'b') stays the same for as long as the half
//   is there, whatever happens around it, so the page keeps it as it is (its output, what was typed). `tab` is the id of
//   its tab: while not split, null or one that isn't open means the newest open tab; while split, null means no tab yet.
//   `view`: 'tab', 'new' (the New job form), 'terminal' (the branch picker of "+ Terminal") or 'closed' (the closed
//   tabs), which cover the half's tab.
// - `active`: the key of the half that tabs open in.
// - `layout`: 'side' (side by side) or 'stack' (top and bottom), the person's choice; `sizes`: the first half's share of
//   the room in each.
// - `wait`: { id, key }, a tab asked for that the page doesn't have yet (it was only just made), and the half it goes in.
import { openTabs, shownTab } from './consoleTabs.js';

export const LAYOUTS = [{ id: 'side', label: 'Side by side' }, { id: 'stack', label: 'Top and bottom' }];
/** The least each half gets (px): its width side by side, its height top and bottom. And how thick the divider is. */
export const MIN_HALF = { side: 280, stack: 140 };
export const DIVIDER = 10;
/** How far an arrow key moves the divider (px). */
export const KEY_STEP = 24;

const half = (key, tab = null) => ({ key, tab, view: 'tab' });
const EVEN = { side: 0.5, stack: 0.5 };

/** The Console as it starts out: one view, of the newest tab. */
export const oneView = (tab = null) => ({ halves: [half('a', tab)], active: 'a', layout: 'side', sizes: EVEN, wait: null });

export const isSplit = (s) => s.halves.length > 1;
export const activeHalf = (s) => s.halves.find((h) => h.key === s.active) ?? s.halves[0];
const otherHalf = (s, key) => s.halves.find((h) => h.key !== key) ?? null;
const withHalf = (s, key, change) => ({ ...s, halves: s.halves.map((h) => (h.key === key ? { ...h, ...change } : h)) });
const onlyHalf = (s, h) => ({ ...s, halves: [h], active: h.key });

/** The tab (from `tabs`) half `h` is about, or null when there is none to show. */
export const halfTab = (s, h, tabs) => (isSplit(s) ? openTabs(tabs).find((t) => t.id === h.tab) ?? null : shownTab(tabs, h.tab));

/**
 * The state brought in line with the open tabs: a half whose tab on show was closed or removed goes away, leaving one
 * view with the other, and a tab that was waited for shows. The very same state when nothing changes.
 */
export function settle(s, tabs) {
  const open = new Set(openTabs(tabs).map((t) => t.id));
  let next = s;
  if (isSplit(s)) {
    const gone = (h) => h.tab != null && !open.has(h.tab);
    const left = s.halves.filter((h) => !(gone(h) && h.view === 'tab'));
    if (left.length === 0) next = onlyHalf(s, { ...activeHalf(s), tab: null });
    else if (left.length === 1) next = onlyHalf(s, left[0]);
    // (Under the New job form or the closed list, the tab wasn't on show: only the tab goes.)
    else if (s.halves.some(gone)) next = { ...s, halves: s.halves.map((h) => (gone(h) ? { ...h, tab: null } : h)) };
  }
  if (next.wait && open.has(next.wait.id)) next = showTab(next, next.wait.id, tabs, next.wait.key);
  return next;
}

/**
 * Show tab `id` in half `key` (the active one, unless said). When it is already on show in the other half, that half
 * becomes the active one instead. A tab the page doesn't have open yet shows once it is (see `wait`).
 */
export function showTab(s, id, tabs, key = s.active) {
  if (!id) return s;
  const mine = s.halves.find((h) => h.key === key) ?? activeHalf(s);
  if (!openTabs(tabs).some((t) => t.id === id)) return { ...s, wait: { id, key: mine.key } };
  const other = otherHalf(s, mine.key);
  if (other?.tab === id && other.view === 'tab') return { ...s, active: other.key, wait: null };
  let next = { ...withHalf(s, mine.key, { tab: id, view: 'tab' }), active: mine.key, wait: null };
  // (The other half holds it under its New job form or closed list: they swap, so no tab is in both.)
  if (other?.tab === id) next = withHalf(next, other.key, { tab: mine.tab });
  return next;
}

/** Show the New job form ('new'), the New terminal picker ('terminal'), the closed tabs ('closed') or the half's tab again ('tab') in half `key` (the active one, unless said). */
export const setView = (s, view, key = s.active) => withHalf(s, key, { view });

/** Make half `key` the active one. */
export const activate = (s, key) => (s.active === key || !s.halves.some((h) => h.key === key) ? s : { ...s, active: key });

/**
 * Split the Console in `layout` ('side' or 'stack'): what is on show stays in the first half, and the second becomes the
 * active one, with the newest of the other open tabs (none: it says how to get one). Already split: only the layout changes.
 */
export function split(s, layout, tabs) {
  if (isSplit(s)) return s.layout === layout ? s : { ...s, layout };
  const first = { ...s.halves[0], tab: halfTab(s, s.halves[0], tabs)?.id ?? null };
  const second = half(first.key === 'a' ? 'b' : 'a', openTabs(tabs).filter((t) => t.id !== first.tab).at(-1)?.id ?? null);
  return { ...s, layout, halves: [first, second], active: second.key };
}

/** Back to one view, with what the active half shows (the other half's, when nothing is in the active one yet). */
export function unsplit(s) {
  if (!isSplit(s)) return s;
  return onlyHalf(s, isEmpty(activeHalf(s)) ? otherHalf(s, s.active) : activeHalf(s));
}

const isEmpty = (h) => h.view === 'tab' && h.tab == null;

/** The halves on show: both, or where only one fits (`one`: a phone or a narrow page) the active one, or the other while it has no tab. */
export function shownHalves(s, one = false) {
  if (!one || !isSplit(s)) return s.halves;
  return [isEmpty(activeHalf(s)) ? otherHalf(s, s.active) : activeHalf(s)];
}

/** Which tabs the row of tabs marks: { active, other }, the ids on show in the active half and in the other one (or null). */
export function marks(s, tabs, one = false) {
  const on = shownHalves(s, one);
  const main = on.find((h) => h.key === s.active) ?? on[0];
  const id = (h) => (h?.view === 'tab' ? halfTab(s, h, tabs)?.id ?? null : null);
  return { active: id(main), other: id(on.find((h) => h !== main)) };
}

/** The layout drawn in a Console `width` wide: the chosen one, but top and bottom while side by side doesn't fit. */
export const drawnLayout = (s, width) => (s.layout === 'side' && width > 0 && width < 2 * MIN_HALF.side + DIVIDER ? 'stack' : s.layout);

/** A first half's share, kept so that both halves have at least their least size in `total` px (without room for that: even). */
export function clampShare(share, total, min) {
  const room = total - DIVIDER;
  if (!(room > 0)) return share;
  if (room < 2 * min) return 0.5;
  return Math.min(1 - min / room, Math.max(min / room, share));
}

/** The share after the divider's key `key` in `layout`, or null when the key does nothing there. */
export function keyShare(share, key, layout, total) {
  const back = layout === 'side' ? 'ArrowLeft' : 'ArrowUp';
  const on = layout === 'side' ? 'ArrowRight' : 'ArrowDown';
  const step = KEY_STEP / Math.max(1, total - DIVIDER);
  const to = key === back ? share - step : key === on ? share + step : key === 'Home' ? 0 : key === 'End' ? 1 : null;
  return to == null ? null : clampShare(to, total, MIN_HALF[layout]);
}

export const setShare = (s, layout, share) => ({ ...s, sizes: { ...s.sizes, [layout]: share } });

const storeKey = (project) => `branch-space:console-split:${project ?? ''}`;

/** What was remembered in this browser for `project` (or the Console as it starts out); tabs gone since are dealt with by `settle`. */
export function loadSplit(project, storage = globalThis.localStorage) {
  try {
    const kept = JSON.parse(storage?.getItem(storeKey(project)) ?? 'null');
    if (!kept || !Array.isArray(kept.tabs)) return oneView();
    const tabs = kept.tabs.slice(0, 2).map((t) => (typeof t === 'string' ? t : null));
    const share = (v) => (Number.isFinite(v) && v > 0 && v < 1 ? v : 0.5);
    const s = {
      ...oneView(tabs[0] ?? null),
      layout: kept.layout === 'stack' ? 'stack' : 'side',
      sizes: { side: share(kept.sizes?.side), stack: share(kept.sizes?.stack) },
    };
    if (tabs.length < 2 || tabs[0] === tabs[1]) return s;
    return { ...s, halves: [half('a', tabs[0]), half('b', tabs[1])], active: kept.active === 1 ? 'b' : 'a' };
  } catch {
    return oneView();
  }
}

/** Remember the split, its layout, the divider's places and the tabs on show. */
export function saveSplit(project, s, storage = globalThis.localStorage) {
  try {
    storage?.setItem(storeKey(project), JSON.stringify({
      tabs: s.halves.map((h) => h.tab), active: s.halves.findIndex((h) => h.key === s.active), layout: s.layout, sizes: s.sizes,
    }));
  } catch {
    // Private windows may refuse; the Console then just starts out with one view.
  }
}
