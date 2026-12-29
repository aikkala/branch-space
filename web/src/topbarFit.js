// Which of the branch picture's top-bar buttons fold into its "More ▾" menu so that the bar stays on one line, and
// which layout the bar takes (one row, two rows or stacked, each first with the full title, then with only the logo).
// App.jsx measures the buttons and the room each side of the bar has; this works out the rest, without the page.

/**
 * The order buttons fold in when the bar runs out of room: the first folds first. ("Go to…" and Settings are not
 * here: they are always in "More", see ALWAYS_FOLDED. Nor is trying a branch: its chip is part of the title, which
 * never folds.)
 */
export const FOLD_ORDER = ['discard', 'suggest', 'latest', 'github', 'clear', 'myversion', 'usage'];

/**
 * Buttons that are always in "More", at every width, and never stand in the bar: "Go to…", which is seldom clicked
 * (Ctrl+K, ⌘K or "/" open it), and Settings (last in the menu, under a divider). Since they are always folded, the
 * "More" button always shows.
 */
export const ALWAYS_FOLDED = ['goto', 'settings'];

/** The key of the "More ▾" button in the layout; it counts only while something is folded into it. */
export const MORE = 'more';

/**
 * How wide one side of the bar is with the `folded` buttons taken out. A side is a row of groups of items; empty
 * items (width 0) and groups left with nothing take no room, and neither do the gaps around them.
 */
export function sideWidth(side, folded) {
  let total = 0;
  let groups = 0;
  for (const group of side.groups) {
    let width = 0;
    let shown = 0;
    for (const item of group) {
      const there = item.key === MORE ? folded.size > 0 : !folded.has(item.key);
      if (!there || !(item.width > 0)) continue;
      width += item.width + (shown ? side.itemGap : 0);
      shown += 1;
    }
    if (!shown) continue;
    total += width + (groups ? side.groupGap : 0);
    groups += 1;
  }
  return total;
}

/**
 * The buttons to fold into "More", in `order` (FOLD_ORDER by default), until every side fits its room. `sides`:
 * [{ avail, itemGap, groupGap, groups: [[{ key, width, foldable }]] }], with the "More" button (key MORE) placed
 * where it shows. Only foldable buttons that are there (width above 0) fold, and only from a side that is too
 * wide; when nothing more can fold, the rest stays as it is. The `always` keys (see ALWAYS_FOLDED) are folded from
 * the start, need not be in `sides`, and come first in the result; with any of them, "More" always counts.
 */
export function fitTopBar(sides, order = FOLD_ORDER, always = []) {
  const folded = new Set(always);
  const where = new Map();
  sides.forEach((side, i) => side.groups.flat().forEach((item) => where.set(item.key, { side: i, item })));
  const tooWide = (side) => sideWidth(side, folded) > side.avail + 0.5;
  for (;;) {
    const over = new Set(sides.map((s, i) => (tooWide(s) ? i : -1)).filter((i) => i >= 0));
    if (!over.size) break;
    const next = order.find((key) => {
      const w = where.get(key);
      return w && !folded.has(key) && w.item.foldable && w.item.width > 0 && over.has(w.side);
    });
    if (!next) break;
    folded.add(next);
  }
  return [...always, ...order.filter((key) => folded.has(key) && !always.includes(key))];
}

/** Window widths up to which the sides stack ('stacked'); wider windows let the measuring pick (see planTopBar). */
export const BREAKPOINTS = { stacked: 640 };

/**
 * The bar's layouts, the preferred first: one row with the full title ('wide'), one row with only the logo
 * ('wide-logo', the "Branch Space" wording hidden), two rows ('two', then 'two-logo') and every part on its own row
 * ('stacked', then 'stacked-logo'). The wording only goes when the row it is on can't hold it otherwise.
 */
export const MODES = ['wide', 'wide-logo', 'two', 'two-logo', 'stacked', 'stacked-logo'];

/** Whether a layout shows the title with only its logo (an item's `bare` width counts then, see planTopBar). */
export const logoOnly = (mode) => mode.endsWith('-logo');

/** A layout without its "-logo" ending: how the bar's parts are arranged ('wide', 'two' or 'stacked'). */
export const arrangement = (mode) => mode.replace(/-logo$/, '');

/** The bar's layouts a window this wide may use, the preferred first. */
export function modesFor(width) {
  if (width > BREAKPOINTS.stacked) return MODES;
  return ['stacked', 'stacked-logo'];
}

/**
 * The room each side has in a layout (with or without its "-logo" ending): 'wide' is three columns with the middle pair between equal
 * sides, 'two' puts the sides on the first line and the middle pair on the next, 'stacked' gives each part a line.
 * `inner` is the bar's width inside its padding, `middle` the middle pair's width, `gap` the gap between columns.
 */
export function sideRoom(mode, { inner, middle, gap }) {
  const arranged = arrangement(mode);
  if (arranged === 'wide') return (inner - middle - 2 * gap) / 2;
  if (arranged === 'two') return (inner - gap) / 2;
  return inner;
}

/** How far (px) the middle pair may leave the middle of the bar to give one side more room, before the bar gives up on one row. */
export const MAX_SHIFT = 140;

/**
 * The room the left and right side have in a layout. Only 'wide' can be uneven: `shift` is how far the middle pair
 * moves to the right (negative: to the left), so the left side gains that much room and the right side loses it.
 */
export function sideRooms(mode, dims, shift = 0) {
  const room = sideRoom(mode, dims);
  if (arrangement(mode) !== 'wide') return [room, room];
  return [room + shift, room - shift];
}

/**
 * The layout and the buttons folded into "More": the first of `modes` where everything fits once buttons are folded,
 * so the bar keeps one row whenever it can, hides the title's wording before giving up on a row, and the middle pair
 * only leaves the middle when the buttons that never fold need its room. In one row ('wide' layouts) the pair first
 * stays in the exact middle, with and without the title's wording; when that is not enough it may move off-centre, by
 * at most MAX_SHIFT, to give the crowded side more room (the plan then has a `shift`, in px, positive to the right,
 * the one that folds the fewest buttons, the smaller move first). Only then does the next layout come. When nothing
 * fits, the last layout, with as much folded as can be. `sides` as for fitTopBar (left side first), without `avail`;
 * an item may have a `bare` width, used instead of its `width` in the "-logo" layouts (the title with only the logo).
 * `always`: the keys always folded into "More" (see ALWAYS_FOLDED and fitTopBar).
 */
export function planTopBar({ modes, inner, middle, gap, sides, order = FOLD_ORDER, always = [] }) {
  const dims = { inner, middle, gap };
  // The sides as they are in a layout with the given rooms (the title bare in the "-logo" layouts).
  const sizedFor = (mode, rooms) => sides.map((side, i) => ({
    ...side,
    avail: rooms[i],
    groups: logoOnly(mode)
      ? side.groups.map((group) => group.map((item) => (item.bare == null ? item : { ...item, width: item.bare })))
      : side.groups,
  }));
  const fits = (sized, folded) => { const set = new Set(folded); return sized.every((side) => sideWidth(side, set) <= side.avail + 0.5); };
  // Tries a layout with the pair `shift` px off the middle: its plan when everything fits, else null.
  const tryMode = (mode, shift) => {
    const sized = sizedFor(mode, sideRooms(mode, dims, shift));
    const folded = fitTopBar(sized, order, always);
    if (!fits(sized, folded)) return null;
    return shift ? { mode, folded, shift } : { mode, folded };
  };
  const wide = modes.filter((mode) => arrangement(mode) === 'wide');
  // The layouts in order, the off-centre versions of the one-row layouts after the centred ones, before the rest.
  const steps = [
    ...modes.filter((mode) => wide.includes(mode)).map((mode) => ({ mode, shifted: false })),
    ...wide.map((mode) => ({ mode, shifted: true })),
    ...modes.filter((mode) => !wide.includes(mode)).map((mode) => ({ mode, shifted: false })),
  ];
  for (const { mode, shifted } of steps) {
    if (!shifted) {
      const plan = tryMode(mode, 0);
      if (plan) return plan;
      continue;
    }
    let best = null;
    const most = Math.floor(Math.min(MAX_SHIFT, sideRoom(mode, dims)));
    for (let shift = 1; shift <= most; shift += 1) {
      for (const s of [shift, -shift]) {
        const plan = tryMode(mode, s);
        if (plan && (!best || plan.folded.length < best.folded.length)) best = plan;
      }
    }
    if (best) return best;
  }
  // Nothing fits: the last layout, centred, with as much folded as can be.
  const last = modes[modes.length - 1];
  return { mode: last, folded: fitTopBar(sizedFor(last, sideRooms(last, dims)), order, always) };
}

/**
 * Whether two plans (see planTopBar, plus the `columns` the bar is drawn with while off-centre) draw the bar the same
 * way: the same layout, the same buttons folded and the same columns. useTopBarFit measures after every render and
 * only sets a new plan when this says it changed.
 */
export function samePlan(a, b) {
  return a.mode === b.mode && a.folded.join() === b.folded.join() && a.columns === b.columns;
}
