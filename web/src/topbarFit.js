// Which of the branch picture's top-bar buttons fold into its "More ▾" menu so that the bar stays on one line.
// App.jsx measures the buttons and the room each side of the bar has; this works out the rest, without the page.

/** The order buttons fold in when the bar runs out of room: the first folds first. */
export const FOLD_ORDER = ['suggest', 'latest', 'github', 'clear', 'myversion', 'usage', 'trying', 'testcopies'];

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
 * wide; when nothing more can fold, the rest stays as it is.
 */
export function fitTopBar(sides, order = FOLD_ORDER) {
  const folded = new Set();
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
  return order.filter((key) => folded.has(key));
}

/** Window widths at which the bar's middle pair drops to its own line ('two'), and the sides stack ('stacked'). */
export const BREAKPOINTS = { two: 1000, stacked: 640 };

/** The bar's layouts a window this wide may use, the preferred first. */
export function modesFor(width) {
  if (width > BREAKPOINTS.two) return ['wide', 'two', 'stacked'];
  if (width > BREAKPOINTS.stacked) return ['two', 'stacked'];
  return ['stacked'];
}

/**
 * The room each side has in a layout: 'wide' is three columns with the middle pair between equal sides, 'two' puts
 * the sides on the first line and the middle pair on the next, 'stacked' gives each side a line of its own.
 * `inner` is the bar's width inside its padding, `middle` the middle pair's width, `gap` the gap between columns.
 */
export function sideRoom(mode, { inner, middle, gap }) {
  if (mode === 'wide') return (inner - middle - 2 * gap) / 2;
  if (mode === 'two') return (inner - gap) / 2;
  return inner;
}

/**
 * The layout and the buttons folded into "More": the first of `modes` where everything fits once buttons are folded,
 * so the middle pair only leaves the middle when the buttons that never fold need its room. When nothing fits, the
 * last layout, with as much folded as can be. `sides` as for fitTopBar, without `avail`.
 */
export function planTopBar({ modes, inner, middle, gap, sides, order = FOLD_ORDER }) {
  let plan = null;
  for (const mode of modes) {
    const room = sideRoom(mode, { inner, middle, gap });
    const sized = sides.map((side) => ({ ...side, avail: room }));
    const folded = fitTopBar(sized, order);
    plan = { mode, folded };
    const set = new Set(folded);
    if (sized.every((side) => sideWidth(side, set) <= side.avail + 0.5)) return plan;
  }
  return plan;
}
